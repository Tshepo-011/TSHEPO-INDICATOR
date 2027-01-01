import { dispatchDueEventAlerts } from '../../server/pushAlerts.ts';

// Runs every minute on Netlify so Fundamentals alerts are pushed even when the
// website and browser tabs are completely closed.
export const config = {
  schedule: '* * * * *',
};

export default async function handler() {
  try {
    const result = await dispatchDueEventAlerts();
    return new Response(JSON.stringify({ ok: true, ...result }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: err instanceof Error ? err.message : 'Alert dispatch failed',
      }),
      { status: 500, headers: { 'Content-Type': 'application/json' } }
    );
  }
}
