import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import crypto from 'node:crypto';
import vm from 'node:vm';
import {createAppHarness} from './lib/app-page-harness.mjs';
import {driverAppVersion} from './lib/app-version-stamp.mjs';
const versions=JSON.parse(fs.readFileSync('asset-versions.json','utf8'));
const helper=fs.readFileSync(versions['detection-experiments.js'],'utf8');
const old=fs.readFileSync('tests/fixtures/driver-app.v80.js','utf8');
const vendor=JSON.parse(fs.readFileSync('vendor/mediapipe/tasks-vision-1.0.1-occulert.1/runtime-manifest.json','utf8'));
const pins=vendor.files.map(({url,integrity})=>({url,integrity}));
function harness(query,extra={}){return createAppHarness({preloadSources:[helper],sandboxOverrides:{location:{search:query},URLSearchParams,...extra}})}
function begin(h){h.startSession();h.run('experimentController?.begin()');}
function calibrated(h){begin(h);h.feed({ear:.3},3400);return h;}

test('parked summary and exported trace use the same loaded driver app stamp',()=>{
 const h=calibrated(harness('?calibration-min=12'));
 const expected=driverAppVersion(versions)+':parked:calibrationMin';
 assert.equal(h.run('fleetPayload().detectorVersion'),expected);
 h.run('running=false;experimentController.stop()');
 assert.equal(h.run('experimentController.exportData().session.detectorVersion'),expected);
});

test('empty query executes exactly the released default pipeline across calibration, eyes, nods, turns, loss and recovery',()=>{
 const before=createAppHarness({sourceOverride:old}),after=harness('');before.startSession();after.startSession();
 assert.equal(after.get('experimentController'),null);assert.equal(after.get('experimentFlags.any'),false);
 const script=[...Array(26).fill({ear:.3}),...Array(40).fill({ear:.08}),...Array(14).fill({ear:.3,noseX:.7}),...Array(40).fill({face:false}),...Array(55).fill({ear:.3}),...Array.from({length:25},(_,i)=>({ear:.15,noseY:i%10<5?.6:.53}))];
 for(const spec of script){before.frame(spec);after.frame(spec);assert.equal(JSON.stringify(after.state()),JSON.stringify(before.state()));
  const current = after.run('fleetPayload()'), baseline = before.run('fleetPayload()');
  for (const field of ['alerts', 'headNods', 'microsleeps', 'perclos', 'distractionSeconds'])
    assert.equal(current[field], baseline[field], field);
  for (const field of ['avgFatigue', 'maxFatigue', 'safetyScore'])
    assert.equal(current[field], after.get('fatigueSampleCount') > 0 ? baseline[field] : null, field);
  for(const field of ['totalDistractionMs','maxFatigue','lastMicro','lastNod','baseClosedThreshold','baseWatchThreshold'])assert.equal(after.get(field),before.get(field),field);
 }
});

test('all exact selected modes disable every cloud route while preserving another ordinary pending outbox',async()=>{
 for(const query of ['?fatigue-timing=elapsed','?ear-units=pixels','?detector=tasks','?noface-escalation=1','?perclos=time','?pitch-gate=1','?distraction-confidence=stable','?eye-visibility=1','?turn-fatigue=hold','?perclos-turn=exclude','?detector=tasks&ear-units=pixels&perclos=time&pitch-gate=1&noface-escalation=1&fatigue-timing=elapsed&distraction-confidence=stable&turn-fatigue=hold']){
  const calls=[];const api=new Proxy({}, {get:(_,name)=>()=>{calls.push(name);return Promise.resolve({})}});
  const h=createAppHarness({initialStorage:{'occulert-cloud-outbox':'ordinary-pending-value'},preloadSources:[helper],sandboxOverrides:{location:{search:query},URLSearchParams,OcculertBackend:api}});
  assert.equal(h.el('cloudConsent').checked,false);assert.equal(h.el('cloudConsent').disabled,true);
  calibrated(h);h.run('cloudConsent.checked=true;cloudReady=true');
  await h.run('beginBackendSession()');h.run("queueBackendEvent('drowsy')");await h.run('retryCloudSummaries()');await h.run('initCloud()');
  await h.run('finishBackendSession(fleetPayload(),{id:"x",scope:{ownerId:"ordinary"},consented:true,eventQueue:Promise.resolve()})');
  await h.run('pushFleet(true)');assert.equal(h.get('getCloudSummaryOutbox()'),null);assert.equal(h.get('cloudSummaryScope()'),null);
  assert.equal(calls.length,0,query);assert.equal(h.run("localStorage.getItem('occulert-cloud-outbox')"),'ordinary-pending-value');
  h.run('experimentController.stop()');
 }
});

test('actual no-face trigger retains cooldown and snooze while authorizing only a private qualified loss with low confidence',()=>{
 const h=calibrated(harness('?noface-escalation=1'));
 h.run('fatigue=40;confidence=100');h.frame({ear:.3});h.run('confidence=0');h.frame({face:false});
 assert.equal(h.state().alerts,1);assert.equal(h.state().confidence,0);assert.equal(h.state().fatigue,37);
 h.feed({face:false},5000);assert.equal(h.state().alerts,1);assert.equal(h.state().fatigue,37);
 h.frame({ear:.3});h.frame({face:false});assert.equal(h.state().alerts,1,'12-second cooldown retained');
 h.run('lastAlert=Date.now()+120000');h.frame({ear:.3});h.frame({face:false});assert.equal(h.state().alerts,1,'future snooze timestamp retained');
 h.run("trigger('Face lost after fatigue',{qualified:true})");assert.equal(h.state().alerts,1,'external guessed eligibility denied');
});

test('optional owned runtime matches all pinned bytes and stays outside default static/offline installation',()=>{
 const sw=fs.readFileSync('sw.js','utf8');
 for(const item of vendor.files){const bytes=fs.readFileSync('.'+item.url);assert.equal(bytes.length,item.bytes);assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),item.sha256);assert.ok(helper.includes(item.integrity));assert.ok(sw.includes(item.integrity));if(item.file.endsWith('.js'))assert.doesNotMatch(bytes.toString(),/new Function\(|\beval\s*\(/)}
 for(const name of ['LICENSE','EMSCRIPTEN-LICENSE','NOTICE.txt'])assert.ok(fs.readFileSync('vendor/mediapipe/tasks-vision-1.0.1-occulert.1/'+name).length);
 for(const name of ['STATIC_ASSETS','CRITICAL_OFFLINE_ASSETS'])assert.doesNotMatch(sw.match(new RegExp('const '+name+' = \\[([\\s\\S]*?)\\];'))[1],/TASKS_RUNTIME_ASSETS|OPTIONAL_ASSETS|detection-experiments/);
 assert.match(sw,/crypto\.subtle\.digest\('SHA-256',bytes\)/);assert.match(sw,/new Request\(request,\{integrity:pin\}\)/);
});

function tasksHarness({pending=false,pinsMatch=true,throws=false}={}){
 let closeCount=0,stamp=0,resolveCreation,appended=0,modelRequests=0,options=null,samples=[];
 const result={faceLandmarks:[[{}]],faceBlendshapes:[{categories:[{categoryName:'eyeBlinkLeft',score:.8},{categoryName:'eyeBlinkRight',score:.6}]}]};
 const detector={close(){closeCount++},detectForVideo(image,at){samples.push({image,at});if(throws)throw Error('Inference failed');stamp+=7;return result}};
 const root={};const context={URLSearchParams,setTimeout,clearTimeout,AbortController,Uint8Array,performance:{now:()=>stamp},
 navigator:{serviceWorker:{controller:{postMessage(message,[port]){queueMicrotask(()=>port.peer.onmessage({data:{type:'occulert.tasks.runtime',pins:pinsMatch?pins:[]}}))}}}},
 MessageChannel:class{constructor(){this.port1={close(){}};this.port2={peer:this.port1}}},fetch:async()=>{modelRequests++;return {ok:true,arrayBuffer:async()=>new ArrayBuffer(1)}},
 document:{createElement(){return {remove(){}}},head:{appendChild(script){appended++;assert.equal(script.integrity,vendor.files[0].integrity);context.Vision={FilesetResolver:{forVisionTasks:async()=>({})},FaceLandmarker:{createFromOptions:(_files,value)=>{options=value;return pending?new Promise(resolve=>{resolveCreation=resolve}):Promise.resolve(detector)}}};queueMicrotask(()=>script.onload())}}}};
 vm.runInNewContext(helper,context);
 return {api:context.OcculertDetectionExperiments,result,resolve:()=>resolveCreation(detector),stats:()=>({closeCount,appended,modelRequests,options,samples})};
}

test('Tasks requests explicit CPU/GPU and matrix outputs, sampling each distinct captured frame without a 500ms throttle',async()=>{
 for(const delegate of ['CPU','GPU']){const h=tasksHarness(),c=h.api.createTasks({delegate});await c.ready;assert.equal(c.status(),'ready');
  assert.equal(h.stats().options.baseOptions.delegate,delegate);assert.equal(h.stats().options.outputFacialTransformationMatrixes,true);
  const image={captured:true};for(const at of [100,235,370]){const result=c.sample(image,at);assert.equal(result.inferenceMs,7)}
  assert.equal(c.sample(image,370),null);assert.equal(h.stats().samples.length,3);assert.ok(h.stats().samples.every(sample=>sample.image===image));c.stop();assert.equal(h.stats().closeCount,1);
 }
});

test('wrong worker pins and inference failures are unavailable; cancelled creation closes its late detector',async()=>{
 const wrong=tasksHarness({pinsMatch:false}),a=wrong.api.createTasks();await a.ready;assert.equal(a.status(),'unavailable');assert.equal(wrong.stats().modelRequests,0);
 const fail=tasksHarness({throws:true}),b=fail.api.createTasks();await b.ready;assert.equal(b.sample({},100),null);assert.equal(b.status(),'unavailable');assert.equal(fail.stats().closeCount,1);
 const late=tasksHarness({pending:true}),statuses=[],c=late.api.createTasks({onStatus:x=>statuses.push(x)});
 while(!late.stats().options)await new Promise(resolve=>setImmediate(resolve));c.stop();late.resolve();await c.ready;assert.equal(late.stats().closeCount,1);assert.deepEqual(statuses,[]);assert.equal(c.sample({},100),null);
});

test('late legacy callbacks from an experimental model cannot enter a new monitor generation',async()=>{
 const callbacks=[];class FaceMesh{setOptions(){}onResults(cb){callbacks.push(cb)}close(){return Promise.resolve()}}
 const h=harness('?perclos=time',{FaceMesh});h.run('verifyDetectionRuntime=async()=>{};loadFaceMeshScript=async()=>{}');
 h.run('experimentGeneration++');await h.run('initModel()');begin(h);h.run('calibrating=false;fatigue=0;confidence=100');
 const data={multiFaceLandmarks:[h.landmarks({ear:.08})]};callbacks[0](data);assert.ok(h.state().fatigue>0);
 h.run('experimentGeneration++');await h.run('discardFaceMesh()');await h.run('initModel()');h.run('fatigue=0');
 callbacks[0](data);assert.equal(h.state().fatigue,0);callbacks[1](data);assert.ok(h.state().fatigue>0);
});

test('mostly closed calibration cannot replace defaults, and unsupported time PERCLOS stays null in actual saved records',async()=>{
 const pixels=harness('?ear-units=pixels');pixels.el('video').videoWidth=360;pixels.el('video').videoHeight=480;begin(pixels);
 pixels.feed({ear:.17},3500);assert.equal(pixels.get('calibrated'),false);assert.equal(pixels.get('eyeClosedThreshold'),.18*4/3);
 assert.equal(pixels.run('experimentController.summary().calibration.samples'),0);
 const time=harness('?perclos=time');begin(time);time.feed({face:false},3500);await time.run('stop()');
 const row=time.run('browserHistoryStore().load()[0]');assert.equal(row.perclos,null);assert.equal(row.experiment.timePerclos.perclos,null);assert.equal(row.experiment.timePerclos.observedMs,0);assert.match(time.el('report').textContent,/PERCLOS: Unavailable/);
 const calibrating=harness('?perclos=time');begin(calibrating);calibrating.el('perclos').textContent='0%';calibrating.feed({ear:.3},1000);assert.equal(calibrating.el('perclos').textContent,'0%');await calibrating.run('stop()');
 const unknown=calibrating.run('browserHistoryStore().load()[0]');assert.equal(unknown.perclos,null);assert.equal(unknown.experiment.timePerclos.observedMs,0);assert.match(calibrating.el('report').textContent,/PERCLOS: Unavailable/);
 const measured=calibrated(harness('?perclos=time'));measured.feed({ear:.3},1000);await measured.run('stop()');
 const zero=measured.run('browserHistoryStore().load()[0]');assert.equal(zero.perclos,0);assert.ok(zero.experiment.timePerclos.observedMs>0);assert.match(measured.el('report').textContent,/PERCLOS: 0%/);
});

test('experimental Stop tears down the old camera immediately and denies restart until its bounded old-model close settles',async()=>{
 let resolveOld,oldStopped=0,newStopped=0;
 const oldStream={getTracks:()=>[{stop(){oldStopped++}}]},newStream={getTracks:()=>[{stop(){newStopped++}}]};
 const closePromise=new Promise(resolve=>resolveOld=resolve);
 const h=harness('?perclos=time',{navigator:{userAgent:'fixture',mediaDevices:{getUserMedia:async()=>newStream}},__oldStream:oldStream,__newStream:newStream,__oldModel:{close:()=>closePromise}});
 begin(h);h.run('stream=__oldStream;faceMesh=__oldModel;video.srcObject=stream;initModel=async()=>{faceMesh={close:async()=>{}}};openSelectedCamera=async()=>__newStream;verifyFirstInference=async()=>{}');
 const oldId=h.get('localSessionId'),stopping=h.run('stop()');assert.equal(oldStopped,1);assert.equal(h.get('stream'),null);assert.equal(h.get('running'),false);
 await h.run('startBtn.onclick()');assert.equal(h.get('running'),false);assert.equal(newStopped,0);assert.equal(h.get('localSessionId'),oldId);
 resolveOld();await stopping;h.clock.advance(1000);await h.run('startBtn.onclick()');assert.equal(h.get('running'),true);assert.equal(h.get('stream===__newStream'),true);assert.equal(newStopped,0);
 const saved=h.run('browserHistoryStore().load()');assert.equal(saved.length,1);assert.equal(saved[0].id,oldId);assert.notEqual(h.get('localSessionId'),oldId);
});

test('late rejection and finally from an old experimental inference cannot stop or clear a newer session',async()=>{
 let rejectOld;const send=new Promise((_,reject)=>rejectOld=reject);
 const h=harness('?perclos=time',{__oldModel:{send:()=>send}});begin(h);h.el('video').readyState=2;
 h.run('faceMesh=__oldModel;lastFrame=0;lastDetectionResultAt=0');const pending=h.run('loop(135)');
 assert.equal(h.get('processingFrame'),true);h.run('experimentGeneration++');h.clock.advance(1000);begin(h);h.run('processingFrame=true');
 const priorFailures=h.get('consecutiveInferenceFailures');const error=new Error('Old inference failed');error.name='DetectionRuntimeError';rejectOld(error);await pending;
 assert.equal(h.get('running'),true);assert.equal(h.get('processingFrame'),true);assert.equal(h.get('consecutiveInferenceFailures'),priorFailures);
});

test('equal preprocessed closed-eye timelines at 3, 7 and 15 fps reach the actual alert within 150ms',()=>{
 const times=[];for(const fps of [3,7,15]){
  const h=harness('?fatigue-timing=elapsed&perclos=time');begin(h);h.run('calibrating=false;calibrated=true;confidence=100');
  const start=h.clock.now;for(let i=0;i<100;i++){h.clock.set(start+i*1000/fps);h.run("updateScore(.08,false,false,true);if(fatigue>=80&&confidence>=45)trigger('Fatigue')");if(h.state().alerts){times.push(h.clock.now-start);break}}
 }assert.equal(times.length,3);assert.ok(Math.max(...times)-Math.min(...times)<=150,JSON.stringify(times));
});

function actualFrame(h,{ear=.3,ratio=.375,noseY=.55,dt=135}={}){
 const lm=h.landmarks({ear,noseY});lm[1]={x:.5,y:.5+ratio*.4};lm[152]={x:.5,y:.9};h.clock.advance(dt);
 h.run('onResults('+JSON.stringify({multiFaceLandmarks:[lm]})+')');
}
test('actual onResults resets smoothing before down/unknown→neutral classification and never grants stale closed support',()=>{
 const h=harness('?pitch-gate=1&perclos=time');begin(h);for(let i=0;i<25;i++)actualFrame(h);assert.equal(h.get('calibrated'),true);
 for(let i=0;i<10;i++)actualFrame(h,{ear:.08,ratio:.6});assert.equal(h.get('eyesClosedSince'),0);
 actualFrame(h,{ear:.3});assert.equal(h.get('fatigue'),0);assert.equal(h.get('eyesClosedSince'),0);
 actualFrame(h,{ear:.3});assert.equal(h.run('experimentController.summary().timePerclos.closedMs'),0);
 const invalid=h.landmarks({ear:.08});invalid[152]={x:.5,y:.5};h.clock.advance(135);h.run('onResults('+JSON.stringify({multiFaceLandmarks:[invalid]})+')');
 actualFrame(h,{ear:.3});assert.equal(h.get('fatigue'),0);assert.equal(h.get('eyesClosedSince'),0);
});
test('actual onResults clears the nod trajectory before a recovery frame after an unknown gap',()=>{
 const h=calibrated(harness('?perclos=time'));h.run('noseYHistory=[];earHistory=[];headNods=0;fatigue=0');
 for(const y of [.5,.5,.5,.56,.56,.56,.56])actualFrame(h,{noseY:y});assert.equal(h.get('headNods'),0);
 actualFrame(h,{noseY:.5,dt:2000});assert.equal(h.get('headNods'),0);assert.equal(h.get('fatigue'),0);
});

function distractionSession(query,personalized,stepMs){
 const h=harness(query);begin(h);
 // An above-range open-eye sample falls back without creating closed-eye history.
 h.feed({ear:personalized ? .3 : .5},3400);
 assert.equal(h.get('calibrated'),personalized);
 h.feed({ear:.3},5000);
 assert.equal(h.get('confidence'),100);
 assert.equal(h.get('alerts'),0);
 h.frame({ear:.3,noseX:.7,stepMs:0});
 const started=h.clock.now;
 return {h,started,stepMs};
}
function firstDistraction({h,started,stepMs}){
 while(h.clock.now-started<7000&&!h.get('alerts'))h.frame({ear:.3,noseX:.7,stepMs});
 return h.run('_sessionLog.find(row=>row.type==="alert"&&row.value==="Distraction")')?.ts-started;
}
for(const personalized of [false,true])for(const stepMs of [135,300]){
 test(`parked stable distraction alerts after ${personalized?'personalized':'default'} calibration at ${stepMs}ms per frame`,()=>{
  const fixture=distractionSession('?distraction-confidence=stable',personalized,stepMs),{h}=fixture;
  assert.equal(h.get('experimentFlags.primary'),false);
  const at=firstDistraction(fixture);
  assert.ok(at>6500&&at<=7000,'first Distraction alert at '+at+'ms');
  assert.equal(h.get('alerts'),1);assert.equal(h.get('escalationLevel'),1);assert.equal(h.get('confidence'),95);
  h.feed({ear:.3,noseX:.7},6000,stepMs);assert.equal(h.get('alerts'),1,'12-second cooldown retained');
 });
 test(`released distraction behavior remains unchanged after ${personalized?'personalized':'default'} calibration at ${stepMs}ms per frame`,()=>{
  const fixture=distractionSession('',personalized,stepMs),at=firstDistraction(fixture);
  if(personalized||stepMs===300)assert.ok(at>6500&&at<=7000);
  else {assert.equal(Number.isNaN(at),true);assert.equal(fixture.h.get('alerts'),0);assert.equal(fixture.h.get('confidence'),35);}
 });
}
test('stable flag leaves every calibrated turn and frontal-recovery sample identical to the released path',()=>{
 for(const stepMs of [135,300]){
  const ordinary=distractionSession('',true,stepMs),parked=distractionSession('?distraction-confidence=stable',true,stepMs);
  for(const noseX of [...Array(60).fill(.7),...Array(15).fill(.5)]){
   ordinary.h.frame({ear:.3,noseX,stepMs});parked.h.frame({ear:.3,noseX,stepMs});
   assert.equal(JSON.stringify(parked.h.state()),JSON.stringify(ordinary.h.state()));
  }
 }
});
test('stable confidence combines with primary experimental scoring at both frame intervals',()=>{
 for(const personalized of [false,true])for(const stepMs of [135,300]){
  const fixture=distractionSession('?distraction-confidence=stable&fatigue-timing=elapsed&perclos=time',personalized,stepMs);
  assert.equal(fixture.h.get('experimentFlags.primary'),true);
  const at=firstDistraction(fixture);assert.ok(at>6500&&at<=7000,'first combined-mode Distraction alert at '+at+'ms');
 }
});
test('stable confidence preserves the confidence guard and future snooze timestamp',()=>{
 for(const scenario of ['low confidence','snoozed']){
  const fixture=distractionSession('?distraction-confidence=stable',false,135),{h}=fixture;
  if(scenario==='low confidence')h.run('confidence=40');else h.run('lastAlert=Date.now()+120000');
  assert.equal(Number.isNaN(firstDistraction(fixture)),true,scenario);assert.equal(h.get('alerts'),0,scenario);
 }
});
test('retained confidence permits the existing Fatigue alert later in a prolonged default-calibration turn',()=>{
 const ordinary=distractionSession('',false,135),parked=distractionSession('?distraction-confidence=stable',false,135);
 ordinary.h.feed({ear:.3,noseX:.7},22000);parked.h.feed({ear:.3,noseX:.7},22000);
 assert.equal(ordinary.h.get('fatigue'),100);assert.equal(ordinary.h.get('alerts'),0);
 const alerts=parked.h.run('_sessionLog.filter(row=>row.type==="alert")');
 assert.deepEqual(JSON.parse(JSON.stringify(alerts.map(row=>row.value))),['Distraction','Fatigue']);
 assert.ok(alerts[0].ts-parked.started>6500&&alerts[0].ts-parked.started<=7000);
 assert.ok(alerts[1].ts-alerts[0].ts>=12000&&alerts[1].ts-alerts[0].ts<=12135);
 assert.equal(parked.h.get('escalationLevel'),2);
});
test('duplicate and malformed distraction-confidence flags leave the ordinary monitor active',()=>{
 for(const query of ['?distraction-confidence=stable&distraction-confidence=stable','?distraction-confidence=stable&distraction-confidence=other','?distraction-confidence=Stable','?distraction-confidence=true','?distraction-confidence=stable%20']){
  const fixture=distractionSession(query,false,135),{h}=fixture;
  assert.equal(h.get('experimentFlags.any'),false,query);assert.equal(h.get('experimentController'),null,query);
  assert.equal(Number.isNaN(firstDistraction(fixture)),true,query);assert.equal(h.get('alerts'),0,query);
 }
});


test('eye visibility leaves the shipped statuses, scores and alerts identical while collecting local trace',()=>{
 const ordinary=harness(''), diagnostic=harness('?eye-visibility=1');begin(ordinary);begin(diagnostic);
 assert.equal(diagnostic.get('experimentFlags.primary'),false);
 assert.equal(diagnostic.el('exportDetectionTrace').hidden,false);
 const script=[...Array(90).fill({ear:.3}),...Array(45).fill({ear:.08}),...Array(30).fill({ear:.3,noseX:.7}),...Array(45).fill({face:false}),...Array(85).fill({ear:.3})];
 for(const spec of script){
  diagnostic.run('experimentController.capture({currentTime:Date.now()/1000})');
  ordinary.frame(spec);diagnostic.frame(spec);
  assert.equal(JSON.stringify(diagnostic.state()),JSON.stringify(ordinary.state()));
  for(const id of ['trackingBadge','status','driveState','driveHint'])assert.equal(diagnostic.el(id).textContent,ordinary.el(id).textContent,id);
 }
 diagnostic.run('running=false;experimentController.stop()');const trace=diagnostic.run('experimentController.exportData()');
 assert.equal(trace.samples.length,script.length);assert.ok(trace.samples.some(row=>row.eyeVisibilityCandidate===1));
 assert.ok(trace.samples.some(row=>row.eyeVisibilityCandidate===null));assert.equal(trace.session.eyeVisibility.validated,false);
 assert.ok(trace.scoringReplay.frames.length>0,'The ordinary scoring replay is retained for later comparison');
 assert.equal(Object.hasOwn(ordinary.run('fleetPayload()'),'eyeVisibility'),false);
});

test('turn hold leaves default scoring identical until maturity and preserves the existing distraction timing',()=>{
 const ordinary=distractionSession('',true,150),parked=distractionSession('?turn-fatigue=hold',true,150);
 assert.equal(parked.h.get('experimentFlags.primary'),false);
 const fields=['confidence','perclosWindow','eyesClosedSince','microsleeps','turnedSince','totalDistractionMs'];
 for(let elapsed=150;elapsed<=25000;elapsed+=150){
  ordinary.h.frame({ear:.3,noseX:.7,stepMs:150});parked.h.frame({ear:.3,noseX:.7,stepMs:150});
  for(const field of fields)assert.equal(JSON.stringify(parked.h.get(field)),JSON.stringify(ordinary.h.get(field)),field);
  assert.equal(parked.h.get('fatigue'),0);
  if(elapsed<=3000)assert.equal(JSON.stringify(parked.h.state()),JSON.stringify(ordinary.h.state()));
 }
 const events=fixture=>JSON.parse(fixture.h.run('JSON.stringify(_sessionLog.filter(row=>row.type==="alert").map(row=>({at:row.ts-sessionStart,reason:row.value})))'));
 const before=events(ordinary),after=events(parked);
 assert.deepEqual(before.map(row=>row.reason),['Distraction','Fatigue']);
 assert.deepEqual(after.map(row=>row.reason),['Distraction','Distraction']);
 assert.deepEqual(after.map(row=>row.at),before.map(row=>row.at));
 assert.equal(after[1].at-after[0].at,12000);
 assert.equal(ordinary.h.get('maxFatigue'),100);assert.equal(parked.h.get('maxFatigue'),0);
 parked.h.frame({ear:.3,noseX:.5,stepMs:150});
 assert.equal(parked.h.get('turnedSince'),0);assert.equal(parked.h.get('fatigue'),0);
});

test('turn hold composes with elapsed, time-PERCLOS and eye-visibility flags without changing confidence or eye metrics',()=>{
 for(const query of ['?fatigue-timing=elapsed','?perclos=time','?fatigue-timing=elapsed&perclos=time','?eye-visibility=1']){
  const base=distractionSession(query,true,150),hold=distractionSession(query+'&turn-fatigue=hold',true,150);
  assert.equal(hold.h.get('experimentFlags.primary'),query!=='?eye-visibility=1');
  for(let elapsed=150;elapsed<=25000;elapsed+=150){
   base.h.frame({ear:.3,noseX:.7,stepMs:150});hold.h.frame({ear:.3,noseX:.7,stepMs:150});
   assert.equal(hold.h.get('fatigue'),0,query);
   for(const field of ['confidence','microsleeps','turnedSince','totalDistractionMs'])assert.equal(hold.h.get(field),base.h.get(field),field);
   assert.equal(hold.h.el('perclos').textContent,base.h.el('perclos').textContent);
  }
  assert.ok(base.h.get('fatigue')>0,query);
 }
});

test('invalid turn hold flags leave every ordinary scoring sample byte-identical',()=>{
 for(const query of ['?turn-fatigue=hold&turn-fatigue=hold','?turn-fatigue=hold&turn-fatigue=off','?turn-fatigue=Hold','?turn-fatigue=true','?turn-fatigue=hold%20']){
  const ordinary=distractionSession('',true,150),invalid=distractionSession(query,true,150);
  assert.equal(invalid.h.get('experimentFlags.any'),false,query);assert.equal(invalid.h.get('experimentController'),null,query);
  for(let elapsed=150;elapsed<=25000;elapsed+=150){
   ordinary.h.frame({ear:.3,noseX:.7,stepMs:150});invalid.h.frame({ear:.3,noseX:.7,stepMs:150});
   assert.equal(JSON.stringify(invalid.h.state()),JSON.stringify(ordinary.h.state()),query);
  }
 }
});

test('the actual excluded-turn pipeline keeps earlier eye samples but never times a microsleep across the turn',()=>{
 const ordinary=calibrated(harness('')),excluded=calibrated(harness('?perclos-turn=exclude'));
 assert.equal(excluded.get('experimentFlags.primary'),false);
 for(const h of [ordinary,excluded]){h.run('confidence=100;earHistory=[]');h.feed({ear:.08},900,150);}
 const before=JSON.parse(JSON.stringify(excluded.get('perclosWindow')));
 for(let i=0;i<167;i++)for(const h of [ordinary,excluded])h.frame({ear:.08,noseX:.7,stepMs:150});
 assert.deepEqual(JSON.parse(JSON.stringify(excluded.get('perclosWindow'))),before,'Excluded observations add neither open nor closed samples');
 assert.equal(excluded.get('eyesClosedSince'),0);assert.equal(excluded.get('microsleeps'),0);
 assert.ok(ordinary.get('microsleeps')>0);
 excluded.frame({ear:.08,stepMs:150});const resumed=excluded.clock.now;
 assert.equal(excluded.get('eyesClosedSince'),resumed);
 for(let i=0;i<10;i++)excluded.frame({ear:.08,stepMs:150});
 assert.equal(excluded.get('microsleeps'),0,'The strict 1500 ms boundary remains unchanged');
 excluded.frame({ear:.08,stepMs:150});assert.equal(excluded.get('microsleeps'),1);
 excluded.frame({face:false,stepMs:150});assert.equal(excluded.get('eyesClosedSince'),0);
 excluded.frame({ear:.08,stepMs:150});assert.equal(excluded.get('eyesClosedSince'),excluded.clock.now,'Face loss still breaks continuity');
});

test('excluded turns prune stale eye samples in the actual runtime without creating microsleeps',()=>{
 const h=calibrated(harness('?perclos-turn=exclude'));h.run('confidence=100');h.feed({ear:.3},900,150);
 for(let i=0;i<405;i++)h.frame({ear:.08,noseX:.7,stepMs:150});
 assert.equal(h.get('perclosWindow.length'),0);assert.equal(h.get('eyesClosedSince'),0);assert.equal(h.get('microsleeps'),0);
 assert.equal(h.get('fatigue'),100,'The independent head-turn fatigue contribution is unchanged');
});

test('exclusion composes with elapsed, no-face, turn-hold and eye-visibility modes',()=>{
 for(const query of ['?fatigue-timing=elapsed','?noface-escalation=1','?fatigue-timing=elapsed&noface-escalation=1','?turn-fatigue=hold&eye-visibility=1','?fatigue-timing=elapsed&turn-fatigue=hold&eye-visibility=1']){
  const h=calibrated(harness(query+'&perclos-turn=exclude'));h.run('confidence=100;earHistory=[]');
  h.feed({ear:.08},900,150);const count=h.get('perclosWindow.length');
  h.feed({ear:.08,noseX:.7},5000,150);
  assert.equal(h.get('perclosWindow.length'),count,query);assert.equal(h.get('microsleeps'),0,query);assert.equal(h.get('eyesClosedSince'),0,query);
  h.frame({ear:.08,stepMs:150});const resumed=h.clock.now;
  for(let i=0;i<10;i++)h.frame({ear:.08,stepMs:150});
  assert.equal(h.get('microsleeps'),0,query);h.frame({ear:.08,stepMs:150});
  assert.equal(h.get('microsleeps'),1,query);assert.equal(h.get('lastMicro')-resumed,1650,query);
 }
});

test('time-PERCLOS already excludes turns and remains byte-identical when the new flag is combined',()=>{
 const base=calibrated(harness('?perclos=time')),excluded=calibrated(harness('?perclos=time&perclos-turn=exclude'));
 for(const h of [base,excluded])h.run('confidence=100');
 for(const spec of [...Array(8).fill({ear:.08}),...Array(30).fill({ear:.08,noseX:.7}),...Array(16).fill({ear:.08}),{face:false}]){
  base.frame({...spec,stepMs:150});excluded.frame({...spec,stepMs:150});
  assert.equal(JSON.stringify(excluded.state()),JSON.stringify(base.state()));
  assert.equal(excluded.run('JSON.stringify(experimentController.summary().timePerclos)'),base.run('JSON.stringify(experimentController.summary().timePerclos)'));
 }
});

test('duplicate and malformed eye-exclusion flags leave the ordinary pipeline byte-identical',()=>{
 for(const query of ['?perclos-turn=exclude&perclos-turn=exclude','?perclos-turn=exclude&perclos-turn=keep','?perclos-turn=Exclude','?perclos-turn=true','?perclos-turn=exclude%20']){
  const base=calibrated(harness('')),invalid=calibrated(harness(query));
  assert.equal(invalid.get('experimentFlags.any'),false,query);assert.equal(invalid.get('experimentController'),null,query);
  for(const spec of [...Array(10).fill({ear:.08}),...Array(50).fill({ear:.08,noseX:.7}),...Array(12).fill({ear:.3}),{face:false}]){
   base.frame({...spec,stepMs:150});invalid.frame({...spec,stepMs:150});
   assert.equal(JSON.stringify(invalid.state()),JSON.stringify(base.state()),query);
  }
 }
});
