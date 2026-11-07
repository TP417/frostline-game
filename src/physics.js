// Shared physics constants. Course generation (nominal speed / coin arcs) and the player
// both read these, so tuning here keeps air-coin arcs lined up with real jumps.
export const PHYS = {
  G: 9.8,
  mu: 0.03, // snow friction coefficient
  drag: 0.00132, // tuned for ~20% higher cruising speed (terminal v ∝ 1/sqrt(drag)) // air drag (per m of v^2)
  carveDrag: 1.4, // m/s^2 at full lateral speed
  minSpeed: 12, // never stall on flats
  startSpeed: 14,
  boostAccel: 13,
  boostMaxSpeed: 67,
  latBase: 8, // lateral speed at standstill
  latPerSpeed: 0.29, // trimmed so carving doesn't get twitchier at the higher speeds // + per m/s of forward speed
  latResp: 6, // ground lateral responsiveness
  airLatResp: 1.6,
  bankPush: 2.6,
  jumpV: 6.8, // ollie impulse
  launchAccel: 1.15, // launch when ground needs > 1.15 g downward pull
  riderHeight: 0.95, // board -> rider center
  spinRate: Math.PI * 3.4, // rad/s
  flipRate: Math.PI * 2.3,
  ghostTime: 1.5,
  crashTime: 1.25,
};
