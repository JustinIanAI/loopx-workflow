#!/usr/bin/env node
// Run two `node --test` buckets concurrently (heavy verification-harness-* files at t=0
// alongside the rest of the parallel suite) without interleaving TAP output.
import { spawn } from 'node:child_process';
import path from 'node:path';

const raw = process.argv[2];
if (!raw) {
  process.stderr.write('run-parallel-buckets: missing JSON payload\n');
  process.exit(2);
}

const { buckets } = JSON.parse(raw);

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

const results = await Promise.all(
  buckets.map((args, idx) => runBucket(args, idx === 0)),
);

let finalCode = 0;
for (let i = 0; i < results.length; i += 1) {
  const r = results[i];
  if (i > 0) {
    if (r.out.length > 0) process.stdout.write(r.out);
    if (r.err.length > 0) process.stderr.write(r.err);
  }
  if (r.error) {
    process.stderr.write(`run-parallel-buckets: ${path.basename(process.argv[1])}: ${r.error.message}\n`);
    finalCode = 1;
  } else if (r.status !== 0) {
    finalCode = r.status;
  }
}

process.exit(finalCode);
