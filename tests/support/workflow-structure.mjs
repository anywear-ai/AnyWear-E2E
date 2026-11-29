import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// #369: what a workflow declares is structure, not text. These tests read the entry's triggers,
// its ordered jobs and each job's ordered steps — a mapping that YAML leaves unordered, and a
// list whose order carries the gate's meaning. Slicing the file between two indentation-anchored
// offsets answers a different question ("how are these bytes laid out?") and goes red on a
// re-indent or a renamed title while the workflow still does the same thing.
//
// This repository has no YAML parser in its dependency set and must not gain one, so this is a
// block-YAML reader for the subset the workflows use rather than a general implementation:
//
//   * block mappings (`key:` and `key: value`), nested by indentation;
//   * block sequences (`- item`, and `- key: value` items, which is how `steps:` is written);
//   * one-line flow sequences (`branches: [main]`);
//   * literal and folded block scalars (`run: |`), whose lines are kept verbatim;
//   * blank lines and `#` comments outside a block scalar;
//   * single- and double-quoted scalars, whose quotes are removed.
//
// A construct outside that subset throws instead of being skipped, and every scalar is returned
// as a string: a reader that quietly dropped a line would make the assertions built on it
// vacuous, which is the one failure mode this design cannot tolerate. The reader is proved twice:
// `scripts/entry-census.test.mjs` asserts `beta-e2e.yml`'s known shape (four jobs in that order,
// twelve `preflight` steps) before any other structural assertion reads the parse, and the
// rewritten tests that read a step's `run` block scalar and nested `env`/`with` mappings fail if
// either is parsed wrongly.

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const workflowDirectory = resolve(moduleDirectory, '..', '..', '.github', 'workflows');

function indentationOf(text) {
  return text.length - text.trimStart().length;
}

function isBlankOrComment(text) {
  const trimmed = text.trim();
  return trimmed === '' || trimmed.startsWith('#');
}

// The first `:` that can end a key: the end of the line, or followed by whitespace. A colon
// inside a value (`description: 'Gate operation: full …'`) is never reached, because the key's
// own colon comes first.
function splitKey(text) {
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== ':') continue;
    const next = text[index + 1];
    if (next === undefined || next === ' ' || next === '\t') {
      return { key: text.slice(0, index), value: text.slice(index + 1).trim() };
    }
  }
  return undefined;
}

function scalarOf(text) {
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) {
    return text.slice(1, -1).replaceAll("''", "'");
  }
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    return text.slice(1, -1);
  }
  return text;
}

function flowSequenceOf(text) {
  const inner = text.slice(1, -1).trim();
  return inner === '' ? [] : inner.split(',').map((item) => scalarOf(item.trim()));
}

/** The value of one `key: <inline value>` line: a flow sequence, or a scalar. */
function inlineValueOf(text) {
  return text.startsWith('[') && text.endsWith(']') ? flowSequenceOf(text) : scalarOf(text);
}

/** `|`, `>`, `|-`, `>-`, `|+`, `>+`: the block-scalar headers YAML allows. */
function blockScalarKind(text) {
  return /^[|>][+-]?$/.test(text) ? text[0] : undefined;
}

/**
 * Parse one workflow document into plain objects, arrays and strings.
 *
 * The cursor walks the significant lines once; `parseNode` recurses on indentation and lets the
 * indentation decide the shape, and a block scalar consumes its own raw lines so the shell it
 * carries is never read as YAML.
 */
function parseDocument(source) {
  const lines = source.split(/\r?\n/);
  let cursor = 0;

  const fail = (index, detail) => {
    throw new Error(`the workflow reader cannot parse line ${index + 1} (${detail}): ${lines[index].trim()}`);
  };

  const skipInsignificant = () => {
    while (cursor < lines.length && isBlankOrComment(lines[cursor])) cursor += 1;
  };

  const nextSignificantIndentation = () => {
    skipInsignificant();
    return cursor < lines.length ? indentationOf(lines[cursor]) : undefined;
  };

  // A block scalar's lines are kept as written, dedented by the block's own indentation — the
  // indentation of its first non-blank line. Blank lines inside it are content; blank lines after
  // it belong to the document and are dropped. A later line indented less than the block is a
  // malformed document rather than a shorter line, so it throws instead of being cut.
  const readBlockScalar = (keyIndent, folded) => {
    const gathered = [];
    let contentIndent;
    while (cursor < lines.length) {
      const text = lines[cursor];
      if (text.trim() === '') {
        gathered.push('');
        cursor += 1;
        continue;
      }
      const lineIndent = indentationOf(text);
      if (lineIndent <= keyIndent) break;
      contentIndent ??= lineIndent;
      if (lineIndent < contentIndent) fail(cursor, 'a block-scalar line indented less than the block');
      gathered.push(text);
      cursor += 1;
    }
    while (gathered.length > 0 && gathered.at(-1) === '') gathered.pop();
    if (contentIndent === undefined) return '';
    return gathered.map((text) => (text === '' ? '' : text.slice(contentIndent))).join(folded ? ' ' : '\n');
  };

  const parseMapping = (indent) => {
    const mapping = {};
    for (;;) {
      skipInsignificant();
      if (cursor >= lines.length) return mapping;
      const lineIndent = indentationOf(lines[cursor]);
      if (lineIndent < indent) return mapping;
      if (lineIndent > indent) fail(cursor, `an indentation increase with no key at column ${indent}`);
      const text = lines[cursor].trimStart();
      if (text.startsWith('-') && (text.length === 1 || text[1] === ' ')) {
        fail(cursor, `a sequence item where column ${indent} needs a key`);
      }
      const entry = splitKey(text);
      if (!entry) fail(cursor, 'a line that is neither a comment nor a `key: value` pair');
      if (Object.hasOwn(mapping, entry.key)) fail(cursor, `the repeated key ${entry.key}`);
      const keyIndent = lineIndent;
      if (entry.value === '') {
        cursor += 1;
        const childIndent = nextSignificantIndentation();
        mapping[entry.key] = childIndent !== undefined && childIndent > keyIndent ? parseNode(childIndent) : null;
        continue;
      }
      const folded = blockScalarKind(entry.value);
      cursor += 1;
      mapping[entry.key] = folded ? readBlockScalar(keyIndent, folded === '>') : inlineValueOf(entry.value);
    }
  };

  const parseSequence = (indent) => {
    const sequence = [];
    for (;;) {
      skipInsignificant();
      if (cursor >= lines.length) return sequence;
      const lineIndent = indentationOf(lines[cursor]);
      if (lineIndent < indent) return sequence;
      if (lineIndent > indent) fail(cursor, `an indentation increase with no item at column ${indent}`);
      const text = lines[cursor].trimStart();
      if (!text.startsWith('-')) return sequence;
      const afterDash = text.slice(1);
      const itemText = afterDash.trimStart();
      if (itemText === '') {
        cursor += 1;
        sequence.push(parseNode(indent + 2));
        continue;
      }
      // A plain scalar item (`- docs/**`) is the list's value; an item carrying a `key: value`
      // pair opens a mapping whose keys sit two columns past the dash.
      if (!splitKey(itemText)) {
        sequence.push(scalarOf(itemText));
        cursor += 1;
        continue;
      }
      // A sequence item that is itself a mapping: `- name: X` opens a mapping whose keys sit two
      // columns past the dash. The line is rewritten in place so the mapping parser reads it as an
      // ordinary first key, and the item's continuation lines line up with it.
      const contentIndent = indent + 1 + (afterDash.length - itemText.length);
      lines[cursor] = ' '.repeat(contentIndent) + itemText;
      sequence.push(parseMapping(contentIndent));
    }
  };

  function parseNode(indent) {
    skipInsignificant();
    if (cursor >= lines.length) return {};
    const text = lines[cursor].trimStart();
    return text.startsWith('-') && (text.length === 1 || text[1] === ' ') ? parseSequence(indent) : parseMapping(indent);
  }

  const document = parseNode(0);
  skipInsignificant();
  if (cursor < lines.length) fail(cursor, 'content after the top-level mapping');
  return document;
}

function stepOf(raw) {
  const step = { ...raw };
  // `with:` and `env:` are mappings whenever a step declares them; a step without one still
  // answers `undefined` for a key instead of throwing. Every other field — `name`, `uses`, `run`,
  // `if`, `shell`, `id` — is exposed under the workflow's own spelling.
  step.with = raw.with ?? {};
  step.env = raw.env ?? {};
  return step;
}

function jobOfMapping(id, raw) {
  return {
    id,
    ...raw,
    permissions: raw.permissions ?? {},
    env: raw.env ?? {},
    steps: (raw.steps ?? []).map(stepOf),
  };
}

function workflowFrom(document, file) {
  return {
    file,
    name: document.name,
    runName: document['run-name'],
    // `on:` is the trigger mapping: each trigger name to its own settings (`branches`,
    // `paths-ignore`, a `workflow_dispatch` input menu). The names are a set; the settings are
    // read by name.
    triggers: document.on ?? {},
    permissions: document.permissions ?? {},
    env: document.env ?? {},
    // #370: the workflow-level `concurrency:` mapping — the account-pool group, its
    // cancellation property and its queue bound are values, not a line layout.
    concurrency: document.concurrency ?? {},
    // `jobs:` is a mapping, so the jobs are exposed in declaration order as a list: "the last job"
    // and "job A runs before job B" are questions about that order.
    jobs: Object.entries(document.jobs ?? {}).map(([id, raw]) => jobOfMapping(id, raw)),
  };
}

/**
 * Read one workflow file and return its parsed structure.
 *
 * `file` is a name inside `.github/workflows/` (`'beta-e2e.yml'`) or an absolute path. The result
 * is `{ file, name, runName, triggers, permissions, env, concurrency, jobs }`; `jobs` is an ordered list of
 * `{ id, ... }` objects carrying each job's own keys (`name`, `if`, `needs`, `outputs`, …) with
 * `permissions`, `env` and `steps` always present, and each step carries whatever fields it
 * declares with `with` and `env` always objects.
 */
export function readWorkflow(file) {
  const path = isAbsolute(file) ? file : join(workflowDirectory, file);
  return workflowFrom(parseDocument(readFileSync(path, 'utf8')), file);
}

/** One job of a parsed workflow, by its id. An absent job is an error, never an empty object. */
export function jobOf(workflow, id) {
  const job = workflow.jobs.find((candidate) => candidate.id === id);
  if (!job) throw new Error(`${workflow.file ?? 'the workflow'} declares no ${id} job`);
  return job;
}

/** One job's step names, in declaration order. */
export function stepNames(job) {
  return job.steps.map((step) => step.name);
}

/** One job's step, by its `name:`. An absent step is an error, never an empty object. */
export function stepNamed(job, name) {
  const step = job.steps.find((candidate) => candidate.name === name);
  if (!step) throw new Error(`the ${job.id} job declares no step named ${JSON.stringify(name)}`);
  return step;
}
