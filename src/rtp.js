// The betting math lives on the Rollerz math engine, not in this build.
//
// This file used to hold the game's own survival curve, multiplier ladder
// and per-route odds. All of it is gone: the STEPPER engine decides the
// ladder, every rung's payout and which rung crashes, and src/rollerz.js is
// the only thing that talks to it. Nothing in the client may re-derive,
// predict or second-guess those numbers — a client-side payout is not a
// payout, and odds the engine did not publish must never reach the screen.
//
// Amount formatting moved too: amounts are minor units and are rendered
// through the session's own Currency (rollerz.fmt), since only the platform
// knows what a unit is worth or how it is written.
