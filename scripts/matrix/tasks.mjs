import { free } from "./free.mjs";
import { matrix } from "./design.mjs";
import "./public.mjs";
import "./local.mjs";
import "./access.mjs";
import "./work.mjs";
export const tasks = [...matrix, ...free];
