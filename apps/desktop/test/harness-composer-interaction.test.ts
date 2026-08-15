import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const composerSource = readFileSync(
  new URL("../ui/console/HarnessComposer.tsx", import.meta.url),
  "utf8",
);

test("the harness composer uses the compact expanded height", () => {
  assert.match(composerSource, /EXPANDED_INPUT_HEIGHT = 'min\(84px, 12vh\)'/);
  assert.doesNotMatch(composerSource, /EXPANDED_INPUT_HEIGHT = 'min\(110px, 12vh\)'/);
});

test("outside interaction collapses the composer without discarding a draft", () => {
  assert.match(composerSource, /composerRef = useRef<HTMLFormElement>\(null\)/);
  assert.match(composerSource, /document\.addEventListener\('pointerdown', collapseWhenOutside, true\)/);
  assert.match(composerSource, /!composerRef\.current\?\.contains\(event\.target\)/);
  assert.doesNotMatch(composerSource, /if \(!text\.trim\(\)\) setExpanded\(false\)/);
  assert.doesNotMatch(composerSource, /setText\(''\)[\s\S]{0,120}setExpanded\(false\)/);
});

test("internal pointer and focus movement keep the composer stable", () => {
  assert.match(composerSource, /onPointerDownCapture=\{\(\) => setExpanded\(true\)\}/);
  assert.match(composerSource, /onFocusCapture=\{\(\) => setExpanded\(true\)\}/);
  assert.match(composerSource, /event\.currentTarget\.contains\(nextTarget\)/);
});

test("selectable coding harnesses load their native model catalog before showing the model selector", () => {
  assert.match(composerSource, /const \[modelsLoadingFor, setModelsLoadingFor\]/);
  assert.match(composerSource, /void onLoadModels\(nextHarnessId\)/);
  assert.match(composerSource, /if \(harnessId\) loadModels\(harnessId\)/);
  assert.match(composerSource, /modelsLoading \? 'Loading models' : selectedModelLabel/);
  assert.match(composerSource, /harness\.capabilities\.modelSelection !== 'native_default_only'/);
});
