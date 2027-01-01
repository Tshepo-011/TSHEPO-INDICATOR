import express from 'express';
import serverless from 'serverless-http';
import { connectLambda } from '@netlify/blobs';
import { apiRouter } from '../../server/api.ts';

const netlifyApp = express();
netlifyApp.use(express.json({ limit: '64kb' }));

// Support every path format Netlify Functions may pass on /api/* redirects
netlifyApp.use('/api', apiRouter);
netlifyApp.use('/.netlify/functions/api', apiRouter);
netlifyApp.use('/', apiRouter);

const serverlessHandler = serverless(netlifyApp);

export const handler = async (event: Parameters<typeof serverlessHandler>[0], context: Parameters<typeof serverlessHandler>[1]) => {
  try {
    connectLambda(event as unknown as Parameters<typeof connectLambda>[0]);
  } catch {
    // Fallback to disk/env storage if Blobs context header is absent
  }
  return serverlessHandler(event, context);
};
