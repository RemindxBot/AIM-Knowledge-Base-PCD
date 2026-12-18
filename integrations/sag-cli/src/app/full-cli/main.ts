import { executeFullCli } from "./create-program.js";
import { createDefaultFullCliRuntime } from "./create-runtime.js";

const runtime = await createDefaultFullCliRuntime();
process.exitCode = await executeFullCli(process.argv, runtime);
