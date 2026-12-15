// The translation worker: Bergamot blocks the thread it runs on while it translates, so it gets its own.
import { Translator } from "./mt.js";
import { serve } from "./rpc.js";
serve(self, new Translator());
//# sourceMappingURL=mt_worker.js.map