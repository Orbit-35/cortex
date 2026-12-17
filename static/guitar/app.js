// Guitar page: wires the tuner and the tuning sheets together and starts listening.
// Audio stays on the device: the mic feeds an analyser, nothing is recorded or sent.
import * as cortex from "/core/cortex.js";
import { keepUpdated, noCallout } from "/core/ui.js";
import { drawGauge, renderTunings, renderStrings, renderA4, start } from "./tuner.js";
import { loadCustom, draftDirty } from "./tunings.js";

drawGauge(); renderTunings(); renderStrings(); renderA4();
cortex.onChange(loadCustom);
loadCustom().then(() => cortex.startAutoSync());
start(); // straight into listening: the browser asks for the mic the first time

keepUpdated(() => !draftDirty()); // don't reload away a half-made custom tuning
noCallout();
