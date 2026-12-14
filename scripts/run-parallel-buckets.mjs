#!/usr/bin/env node
// Run two `node --test` buckets concurrently (heavy verification-harness-* files at t=0
// alongside the rest of the parallel suite) without interleaving TAP output.
import { spawn } from 'node:child_process';
import path from 'node:path';

// Resolve only once the chunk has actually been handed to the OS pipe. A
// buffered chunk can be far larger than the 64 KiB pipe buffer, so callers
// must await this before exiting: `process.exit()` would discard everything
// still queued in the stream and truncate the bucket's TAP tail (including
// the `# fail` summary).
/**
 * @param {import('node:stream').Writable} stream
 * @param {Buffer | string} chunk
 * @returns {Promise<void>}
 */
function writeFully(stream, chunk) {
  return new Promise((resolve, reject) => {
    if (!chunk || chunk.length === 0) {
      resolve();
      return;
    }
    stream.write(chunk, (error) => (error ? reject(error) : resolve()));
  });
}

function runBucket(args, streamLive) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--test', ...args], {
      stdio: streamLive ? 'inherit' : ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    const outChunks = [];
    const errChunks = [];
    if (!streamLive) {
      child.stdout.on('data', (c) => outChunks.push(c));
      child.stderr.on('data', (c) => errChunks.push(c));
    }
    child.on('error', (err) => {
      resolve({ status: 1, error: err, out: Buffer.concat(outChunks), err: Buffer.concat(errChunks) });
    });
    child.on('close', (code, signal) => {
      const status = code === null ? 1 : code;
      resolve({ status, signal, out: Buffer.concat(outChunks), err: Buffer.concat(errChunks) });
    });
  });
}

async function main(raw) {
  const { buckets } = JSON.parse(raw);

  const results = await Promise.all(
    buckets.map((args, idx) => runBucket(args, idx === 0)),
  );

  let finalCode = 0;
  for (let i = 0; i < results.length; i += 1) {
    const r = results[i];
    if (i > 0) {
      await writeFully(process.stdout, r.out);
      await writeFully(process.stderr, r.err);
    }
    if (r.error) {
      await writeFully(process.stderr, `run-parallel-buckets: ${path.basename(process.argv[1])}: ${r.error.message}\n`);
      finalCode = 1;
    } else if (r.status !== 0) {
      finalCode = r.status;
    }
  }

  // Never call process.exit() here: it would exit before Node drains the
  // stdout/stderr pipes, truncating anything beyond the 64 KiB pipe buffer.
  // Setting exitCode lets the event loop flush the pending writes first and
  // then exit naturally with the bucket's status.
  process.exitCode = finalCode;
}

const raw = process.argv[2];
if (!raw) {
  process.exitCode = 2;
  await writeFully(process.stderr, 'run-parallel-buckets: missing JSON payload\n');
} else {
  try {
    await main(raw);
  } catch (error) {
    process.exitCode = 1;
    await writeFully(process.stderr, `run-parallel-buckets: ${error.message}\n`).catch(() => {});
  }
}
