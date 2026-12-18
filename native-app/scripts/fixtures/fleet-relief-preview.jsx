import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FleetOperationsPanel } from '../../components/FleetOperationsPanel';
import { chooseViewer, handoffOperator, reliefProgress, resetHandoffBoard, resetReliefBoard } from './fleet-preview-mocks';

const handoff = __HANDOFF_PREVIEW__;
const start = handoff ? resetHandoffBoard : resetReliefBoard;
const initialRole = handoff ? 'manager' : 'driver';
start();

const guide = {
  choose: ['Pick a replacement', 'Alex has parked Truck 102. As Manager, choose a replacement and assign Casey Brooks.'],
  assigned: ['Meet at the truck', 'Switch to Casey. Imagine both drivers are parked together, then select “I’m at the truck.”'],
  together: ['Hand over the keys', 'Switch to Alex. Once Casey has the keys, confirm the exchange. The same trip continues.'],
  complete: ['Handoff recorded', 'Open Activity to see who exchanged the keys and when. Switch to Casey to continue the trip or Alex to see the break.'],
  unavailable: ['No replacement available', 'Casey is no longer available. Return Casey to available status or reset the sample.'],
  ready: ['Request help', 'Alex has parked Truck 102. Choose Request a relief driver and confirm that Alex is parked.'],
  waiting: ['Review the request', 'Switch to Manager and acknowledge Alex’s request. The truck stays assigned to Alex.'],
  seen: ['Coordinate with dispatch', 'Switch to Driver. Imagine you’ve spoken with dispatch and arranged help, then close the request.'],
  closed: ['Request closed', 'The truck and trip stay with Alex. Closing the request does not assign another driver or record an arrival.'],
  off: ['Checked out', 'Alex’s shift has ended. Reset the sample to try the relief request again.'],
  idle: ['No active trip', 'Start a truck trip or reset the sample to try the relief request.'],
};

function ReliefPreview() {
  const [role, setRole] = useState(initialRole);
  const mode = role === 'manager' ? 'manager' : 'driver';
  const [step, setStep] = useState(reliefProgress);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    const update = () => { setStep(reliefProgress()); setNotice(''); };
    const notify = event => setNotice(String(event.detail));
    window.addEventListener('fleet-preview-update', update);
    window.addEventListener('fleet-preview-notice', notify);
    return () => {
      window.removeEventListener('fleet-preview-update', update);
      window.removeEventListener('fleet-preview-notice', notify);
    };
  }, []);
  useEffect(() => { window.scrollTo(0, 0); }, [role, revision, step]);
  const switchTo = next => { setNotice(''); chooseViewer(next); setRole(next); };
  const reset = () => {
    start();
    setRevision(value => value + 1);
    setStep(reliefProgress());
    switchTo(initialRole);
  };
  const stage = (handoff ? ['choose', 'assigned', 'together', 'complete'] : ['ready', 'waiting', 'seen', 'closed']).indexOf(step);
  return <div className="relief-preview">
    <style>{`
      .relief-preview{max-width:1020px;margin:auto;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,440px);gap:7%;padding:44px 32px;align-items:start}
      .guide{position:sticky;top:44px}.guide h1{font-size:clamp(36px,5vw,62px);line-height:1.05;letter-spacing:-.048em;margin:26px 0 14px}
      .guide p{line-height:1.55;color:#b3bccb;margin:0 0 16px}.guide h2{font-size:22px;margin:14px 0 8px}
      .steps{display:flex;gap:7px;margin-top:32px}.steps span{height:5px;flex:1;border-radius:6px;background:#293241}
      .steps span[data-lit=true]{background:#64d2ff}.relief-preview .preview-surface{margin:0;min-width:0}
      .guide .preview-controls{margin:22px 0;align-items:center}.guide button:last-child{border:0;text-decoration:underline;background:transparent}
      .operator{display:flex;justify-content:space-between;align-items:center;padding:15px 18px;gap:12px;margin-top:22px;
        border-radius:14px;background:#111c27;border:1px solid #263c4b;flex-wrap:wrap}
      .operator span{color:#bad6e2;font-size:14px}.operator strong{color:#78e1c7;font-weight:600}
      .guide button{min-height:46px}
      .guide .offline{font-size:13px;line-height:1.6;color:#aab7ca}.guide .kicker{display:flex;align-items:center;gap:10px}
      @media(max-width:820px){.relief-preview{display:block;padding:18px;max-width:480px}.guide{position:static}
        .guide h1{font-size:32px;margin:14px 0 8px}.guide h2{font-size:18px}.guide p{font-size:14px;margin-bottom:8px}
        .steps{margin-top:14px}.guide .preview-controls{margin:14px 0}.guide button{font-size:14px;padding:10px 13px}
        .relief-preview .preview-surface{padding:10px 0;border:0;max-width:100%}}
    `}</style>
    <aside className="guide">
      <div className="kicker"><svg width="34" height="26" viewBox="0 0 34 26" fill="none" aria-hidden="true">
        <path d="M2 13Q17 -8 32 13Q17 34 2 13Z" stroke="#64d2ff" strokeWidth="2.2"/>
        <circle cx="17" cy="13" r="5" fill="#64d2ff"/></svg>
        <span className="preview-brand">OCCULERT · FLEET PREVIEW</span></div>
      <h1>{handoff ? 'Pass the keys' : 'Driver relief'}</h1>
      <p className="offline">Sample data only. Nothing is saved or sent to a real dispatcher.</p>
      {handoff && <div className="operator"><span>Truck 102 · Current driver</span>
        <strong>{handoffOperator()}</strong></div>}
      <div className="steps" aria-hidden="true">{[0, 1, 2, 3].map(i => <span key={i} data-lit={i <= stage} />)}</div>
      <div role="status"><h2>{guide[step][0]}</h2><p>{guide[step][1]}</p></div>
      <nav className="preview-controls" aria-label="Preview role">
        {handoff && <button aria-pressed={role === 'manager'} onClick={() => switchTo('manager')}>Manager</button>}
        <button aria-pressed={role === 'driver'} onClick={() => switchTo('driver')}>{handoff ? 'Alex' : 'Driver'}</button>
        {handoff ? <button aria-pressed={role === 'replacement'} onClick={() => switchTo('replacement')}>Casey</button>
          : <button aria-pressed={role === 'manager'} onClick={() => switchTo('manager')}>Manager</button>}
        <button onClick={reset}>Reset sample</button>
      </nav>
      {notice && <div className="preview-notice" role="status">{notice}</div>}
    </aside>
    <main className="preview-surface" aria-label={mode === 'manager' ? 'Manager preview' : 'Driver preview'}>
      <FleetOperationsPanel key={role + revision} mode={mode} />
    </main>
  </div>;
}

createRoot(document.getElementById('root')).render(<ReliefPreview />);
