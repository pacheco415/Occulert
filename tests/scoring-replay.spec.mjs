import {test,expect} from '@playwright/test';
import {prepareDetectorPage} from './helpers/detector-runtime.mjs';
import {createReleasedScoringOracle,initialScoringState,syntheticScoringTrace,SCORING_EPOCH} from '../benchmark/released-scoring-oracle.mjs';
import {landmarks,scoringGeometryInitScript} from './helpers/scoring-replay-geometry.mjs';
import {replayScoring} from '../benchmark/replay-scoring.mjs';
import {readFileSync} from 'node:fs';
import {driverAppVersion} from '../scripts/lib/app-version-stamp.mjs';

const appVersion=driverAppVersion(JSON.parse(readFileSync(new URL('../asset-versions.json',import.meta.url))));

test.beforeEach(async({page})=>{await prepareDetectorPage(page);await page.addInitScript({content:scoringGeometryInitScript});});
const fields=['fatigue','confidence','maxFatigue','fatigueSampleSum','fatigueSampleCount','eyesClosedSince','microsleeps','lastMicro','turnedSince','totalDistractionMs','noFaceSince','lastFaceSeen','calibrating','calibrated','baselineEAR','baseClosedThreshold','baseWatchThreshold','eyeClosedThreshold','eyeWatchThreshold','lastAlert','lastNod','headNods'];
async function runBrowserTrace(page,frames,record,state=initialScoringState()) {
    // Transfer scalar observations, not 468 nested point objects per frame.
    // Expand fresh identical geometry in the browser; never reduce frame coverage.
    return page.evaluate(({frames,state,fields,epoch,record})=>{
        window.__replayAt=0;Date.now=()=>epoch+window.__replayAt;performance.now=()=>window.__replayAt;
        Object.assign(window,{});
        // These are the actual owned driver bindings, matching a newly started
        // local session. Inference is supplied by deterministic scalar geometry.
        fatigue=state.fatigue;confidence=state.confidence;maxFatigue=state.maxFatigue;fatigueSampleSum=0;fatigueSampleCount=0;
        perclosWindow=[];eyesClosedSince=0;microsleeps=0;lastMicro=0;turnedSince=0;totalDistractionMs=0;noFaceSince=0;lastFaceSeen=0;
        calibrating=state.calibrating;calibrated=state.calibrated;calibrationUntil=state.calibrationUntil;calibrationSamples=[];
        baselineEAR=.28;baseClosedThreshold=.18;baseWatchThreshold=.22;eyeClosedThreshold=.18;eyeWatchThreshold=.22;
        lastAlert=0;earHistory=[];noseYHistory=[];lastNod=0;headNods=0;alerts=0;lastEscalation=0;escalationLevel=0;_sessionLog=[];
        yawnCount=0;lastYawn=0;_mouthOpenSince=0;_marHist=[];
        running=true;starting=false;sessionStart=epoch;localSessionId='browser-scoring-replay';cloudConsent.checked=false;
        Object.defineProperty(video,'videoWidth',{configurable:true,value:360});Object.defineProperty(video,'videoHeight',{configurable:true,value:480});canvas.width=360;canvas.height=480;
        if(record)experimentController.begin();
        const result=[];
        for(const frame of frames){window.__replayAt=frame.atMs;if(record)experimentController.capture({currentTime:frame.atMs/1000});const points=window.__scoringReplayLandmarks(frame);onResults({multiFaceLandmarks:points?[points]:[]});
            const current={fatigue,confidence,maxFatigue,fatigueSampleSum,fatigueSampleCount,eyesClosedSince,microsleeps,lastMicro,turnedSince,totalDistractionMs,noFaceSince,lastFaceSeen,calibrating,calibrated,baselineEAR,baseClosedThreshold,baseWatchThreshold,eyeClosedThreshold,eyeWatchThreshold,lastAlert,lastNod,headNods};
            result.push(fields.map(key=>current[key]));}
        running=false;if(record)experimentController.stop();
        return {result,alerts:_sessionLog.filter(row=>row.type==='alert').map(row=>({atMs:row.ts-epoch,reason:row.value})),trace:record?experimentController.exportData():null,yawnCount};
    },{frames,state,fields,epoch:SCORING_EPOCH,record});
}

for(const fps of [3,7,15])test(`actual released driver matches immutable v97 scoring and alert timestamps at ${fps}fps`,async({page})=>{
    await page.goto('/app.html');await expect.poll(()=>page.evaluate(()=>window.OcculertStartup?.isReady())).toBe(true);
    const frames=syntheticScoringTrace(fps),oracle=createReleasedScoringOracle(),expected=[];
    for(const frame of frames){const state=oracle.landmarks(frame.atMs,landmarks(frame));expected.push(fields.map(key=>state[key]));}
    const actual=await runBrowserTrace(page,frames,false);
    expect(actual.result).toEqual(expected);expect(actual.alerts).toEqual(oracle.alerts);
});

test('actual observer v3 export replays its captured released scores and decisions',async({page})=>{
    await page.goto('/app.html?observer=1');await expect.poll(()=>page.evaluate(()=>window.OcculertStartup?.isReady())).toBe(true);
    const actual=await runBrowserTrace(page,syntheticScoringTrace(7),true),replay=replayScoring(actual.trace),released=replay.variants.find(row=>row.name==='released');
    expect(actual.trace.version).toBe(3);expect(actual.trace.scoringReplay.version).toBe(2);expect(released.status).toBe('available');expect(released.clockFallbacks).toEqual({});
    expect(released.samples.map(row=>[row.fatigue,row.confidence])).toEqual(actual.result.map(row=>row.slice(0,2)));
    expect(released.alerts.map(row=>row.at_ms)).toEqual(actual.trace.legacyAlerts.map(row=>row.atMs));
});

test('actual yawn detection exports the same-frame score, peak and accepted alert',async({page})=>{
    await page.goto('/app.html?observer=1');await expect.poll(()=>page.evaluate(()=>window.OcculertStartup?.isReady())).toBe(true);
    const frames=[9000,9600,10200,10201].map(atMs=>({atMs,hasFace:true,ear:.2,mar:.8,turned:false,nod:false}));
    const state=initialScoringState({calibrating:false,calibrated:true,confidence:100,fatigue:71,maxFatigue:71});
    const actual=await runBrowserTrace(page,frames,true,state),replay=replayScoring(actual.trace),released=replay.variants.find(row=>row.name==='released');
    expect(actual.yawnCount).toBe(1);
    expect(actual.trace.scoringReplay.frames.map(row=>row.yawn)).toEqual([false,false,false,true]);
    expect(actual.result.at(-1).slice(0,5)).toEqual([87,100,87,304,4]);
    expect(actual.alerts).toEqual([{atMs:10201,reason:'Fatigue'}]);
    expect(released.samples.map(row=>[row.fatigue,row.confidence])).toEqual(actual.result.map(row=>row.slice(0,2)));
    expect(released.alerts).toEqual([{at_ms:10201,reason:'Fatigue'}]);
    expect(released.finalState.maxFatigue).toBe(87);
    expect(released.finalState.fatigueSampleSum).toBe(304);
    expect(released.finalState.fatigueSampleCount).toBe(4);
    expect(released.clockFallbacks).toEqual({});
});

test('calibration-only flag is non-primary, identified and blocks actual cloud entrypoints',async({page})=>{
    const calls=[];page.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/api/'))calls.push(request.url());});
    await page.goto('/app.html?calibration-min=12&event-outbox=1');await expect.poll(()=>page.evaluate(()=>window.OcculertStartup?.isReady())).toBe(true);
    await expect(page.locator('#cloudConsent')).toBeDisabled();
    const result=await page.evaluate(async()=>{cloudConsent.checked=true;cloudReady=true;running=true;sessionStart=Date.now();
        const id=await beginBackendSession();queueBackendEvent('drowsy');await pushFleet(true,{});await initCloud();
        return {id,minimum:calibrationMinimumSamples,primary:experimentFlags.primary,names:experimentFlags.names,cloudReady,version:fleetPayload().detectorVersion};});
    expect(result).toEqual({id:null,minimum:12,primary:false,names:['calibrationMin'],cloudReady:false,version:appVersion+':parked:calibrationMin'});expect(calls).toEqual([]);
});

test('session report identifies the frame count used for personalized calibration', async ({page}) => {
    await page.goto('/app.html');
    await expect(page.locator('#startBtn')).toBeEnabled();
    for (const [samples, expected] of [[[], 'Default'], [[.17], 'Personalized from 1 frame'], [Array(12).fill(.30), 'Personalized from 12 frames']]) {
        await page.evaluate(async samples => {
            running = true; sessionStart = Date.now() - 10000;
            calibrated = samples.length > 0; calibrationSamples = samples;
            await localLifecycle.stopLocalSession();
        }, samples);
        await expect(page.locator('#report')).toContainText('Calibration: ' + expected);
    }
});
