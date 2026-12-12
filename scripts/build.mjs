#!/usr/bin/env node
/**
 * Medicsys Pharmacy — Parallel Build Runner
 *
 * Configures libuv threadpool concurrency before importing Vite so file reads,
 * crypto hashing, and multi-environment Rolldown builds execute with higher
 * parallelism on multi-core machines.
 */

import { availableParallelism } from 'node:os';

const optimalThreads = Math.min(32, Math.max(8, availableParallelism() * 2));
if (!process.env.UV_THREADPOOL_SIZE) {
  process.env.UV_THREADPOOL_SIZE = String(optimalThreads);
}

const { createBuilder } = await import('vite');

async function runBuild() {
  const builder = await createBuilder({
    mode: process.env.NODE_ENV === 'development' ? 'development' : 'production',
  });
  await builder.buildApp();
}

runBuild().catch((err) => {
  console.error(err);
  process.exit(1);
});
