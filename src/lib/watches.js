/**
 * When does a watch fire?
 *
 * A landed aircraft stops transmitting, so "no signal" is the normal state
 * after landing rather than a reason to keep waiting — but before it has been
 * seen in the air, "on the ground" could equally be the gate it has not left
 * yet. So the trigger is always a transition, never an absolute state:
 *
 *   departed  fires the first time it is seen airborne
 *   landed    fires once it was seen airborne and is no longer
 *
 * Pure, so the transitions can be tested without a network or a clock.
 */
export function watchFires(watch, info) {
  const airborne = Boolean(info?.found && !info.onGround);
  const wasAirborne = Boolean(watch?.saw_air);
  if (watch?.condition === "departed") return { fire: airborne && !wasAirborne, airborne, sawAir: wasAirborne || airborne };
  return { fire: wasAirborne && !airborne, airborne, sawAir: wasAirborne || airborne };
}
