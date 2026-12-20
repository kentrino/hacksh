#!/usr/bin/env node
import { runMain } from "hacksh";
import { greetCommand } from "../src/command.js";

await runMain(greetCommand);
