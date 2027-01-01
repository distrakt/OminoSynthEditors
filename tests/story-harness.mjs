/**
 * Shared Executable User-Story Harness for Omino Synth Editors tests.
 *
 * Any test file can import { createStorySuite } and wrap user-facing assertions
 * in story(title, why, fn) — capturing "what were we thinking?" right next to
 * the live assertions. Normal runs stay quiet (and print the `why` if a story
 * fails); passing `--stories` prints the verified human-readable index card.
 */

export function createStorySuite(suiteTitle, rawArgs = null) {
  const argList = rawArgs
    ? Array.from(rawArgs)
    : typeof globalThis.arguments !== 'undefined'
      ? Array.from(globalThis.arguments)
      : [];
  const showStories = argList.includes('--stories');
  const stories = [];

  function story(title, why, fn) {
    stories.push({ title, why, fn });
  }

  async function run({ printSummary = false } = {}) {
    if (showStories && stories.length > 0) {
      print(`\n=== ${suiteTitle} ===`);
    }
    for (let i = 0; i < stories.length; i++) {
      const s = stories[i];
      try {
        await s.fn();
      } catch (err) {
        throw new Error(
          `[${suiteTitle}] Story ${i + 1} failed: "${s.title}"\n  Why: ${s.why}\n  Error: ${err?.message || err}`
        );
      }
      if (showStories) {
        print(`\n${i + 1}. ${s.title}`);
        print(`   ${s.why}`);
      }
    }
    if (!showStories && printSummary) {
      print(`OK: ${stories.length} ${suiteTitle.toLowerCase()} stories passed (run with --stories to print).`);
    }
    return stories.length;
  }

  return { story, run, showStories };
}
