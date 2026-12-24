#!/usr/bin/env node
// Generate THIRD_PARTY_NOTICES.md from the installed npm dependency tree.
// Python packages and model files in services/stt and services/tts are listed
// in the header text because they are installed inside those images.
import { execSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const raw = execSync("corepack pnpm licenses list --json", {
  cwd: root,
  encoding: "utf8",
  stdio: ["ignore", "pipe", "ignore"],
  maxBuffer: 64 * 1024 * 1024,
});
const groups = JSON.parse(raw);

const lines = [
  "# Third-party notices",
  "",
  "Agent Hub includes or depends on the software below. Each component stays",
  "under its own license. The full license text of each npm package is in its",
  "package directory in `node_modules` and in the published container images and",
  "npm tarball where applicable.",
  "",
  "This file is generated with `node scripts/generate-notices.mjs`. Do not edit",
  "the npm dependency list by hand.",
  "",
  "## Python packages and models in the STT and TTS images",
  "",
  "- faster-whisper (MIT) - https://github.com/SYSTRAN/faster-whisper",
  "- Whisper small.en model (MIT, OpenAI Whisper) - https://github.com/openai/whisper",
  "- Piper TTS (MIT) - https://github.com/OHF-Voice/piper1-gpl",
  "- en_US-lessac-medium voice model - see the Piper voices model card:",
  "  https://huggingface.co/rhasspy/piper-voices",
  "- FastAPI (MIT), Uvicorn (BSD-3-Clause), python-multipart (Apache-2.0)",
  "",
  "## npm dependencies",
  "",
  "| Component | Version | License |",
  "| --- | --- | --- |",
];

const rows = [];
for (const [groupLicense, packages] of Object.entries(groups)) {
  for (const pkg of packages) {
    const versions = Array.isArray(pkg.versions) ? pkg.versions.join(", ") : String(pkg.versions ?? "");
    const license = pkg.license || groupLicense;
    const name = String(pkg.name ?? "").replaceAll("|", "\\|");
    rows.push(`| ${name} | ${versions} | ${license} |`);
  }
}
rows.sort((a, b) => a.localeCompare(b));
lines.push(...rows);
lines.push(
  "",
  "## Notes",
  "",
  "- `@anthropic-ai/claude-agent-sdk` is distributed under Anthropic's terms.",
  "  It is an optional connector dependency used only for Claude Code agents.",
  "- `machina` is used under the MIT option of its MIT-or-GPL license.",
  "- The project license (MIT + NO CLAUDE, MITNC-1.0) applies to Agent Hub",
  "  itself, not to these third-party components.",
  "",
);

writeFileSync(resolve(root, "THIRD_PARTY_NOTICES.md"), lines.join("\n"));
console.log(`Wrote THIRD_PARTY_NOTICES.md with ${rows.length} npm components`);
