import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FleetOperationsPanel } from '../../components/FleetOperationsPanel';
import { resetBoard } from './fleet-preview-mocks';

function Preview() {
  const [mode, setMode] = useState('manager');
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  // A long manager board can leave the shorter shift screen under the sticky header.
  useEffect(() => { window.scrollTo(0, 0); }, [mode, revision]);
  useEffect(() => {
    const show = event => setNotice(String(event.detail));
    window.addEventListener('fleet-preview-notice', show);
    return () => window.removeEventListener('fleet-preview-notice', show);
  }, []);
  return <>
    <header className="preview-bar"><div className="preview-inner">
      <div className="preview-brand">OCCULERT · NATIVE FLEET PREVIEW</div>
      <p className="preview-note">Sample data only · Changes reset on reload.<br />
        {mode === 'manager' ? 'Find Truck 101 under Waiting for pickup. Acknowledge Alex’s request, then switch to Driver.'
          : 'You’re Alex. Confirm pickup, then return to Manager to see Casey’s open request.'}</p>
      <nav className="preview-controls" aria-label="Preview role">
        <button aria-pressed={mode === 'manager'} onClick={() => { setMode('manager'); setNotice(''); }}>Manager</button>
        <button aria-pressed={mode === 'driver'} onClick={() => { setMode('driver'); setNotice(''); }}>Driver</button>
        <button onClick={() => { resetBoard(); setRevision(value => value + 1); setNotice('Sample data reset.'); }}>Reset sample data</button>
      </nav>
      {notice && <div className="preview-notice" role="status">{notice}</div>}
    </div></header>
    <main className="preview-surface" aria-label={mode === 'manager' ? 'Manager preview' : 'Driver preview'}>
      <FleetOperationsPanel key={mode + revision} mode={mode} />
    </main>
  </>;
}

createRoot(document.getElementById('root')).render(<Preview />);
