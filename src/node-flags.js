// V8 settings for this system's processes. --max-semi-space-size=1 returns short-lived garbage quickly: measured
// 95 MB instead of 170 MB on the classification workload, for about 11% more time on that step.
// A hard heap ceiling only where a crash is cheap (a job or a lane child fails and is reported; nothing else stops).
const LEAN = ['--max-semi-space-size=1'];
export const FLAGS = {
  control: LEAN,                                   // conductor + dashboard: no ceiling, a warning instead (Phase F)
  broker: LEAN,                                    // holds the Edge connection: must never be killed by a ceiling
  job: [...LEAN, '--max-old-space-size=256'],      // one browser job
  lane: [...LEAN, '--max-old-space-size=256'],     // website reading, website people
};
