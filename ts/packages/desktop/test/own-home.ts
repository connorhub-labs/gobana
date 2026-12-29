/** Imported before the app: its data folder is a temporary one, so a test never writes into the real one (~/.gobana). */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.GOBANA_HOME = mkdtempSync(join(tmpdir(), "gobana-home-"));
