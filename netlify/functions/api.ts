import express from 'express';
import serverless from 'serverless-http';
import { apiRouter } from '../../server/api.ts';

const netlifyApp = express();
netlifyApp.use(express.json({ limit: '64kb' }));

// Support every path format Netlify Functions may pass on /api/* redirects
netlifyApp.use('/api', apiRouter);
netlifyApp.use('/.netlify/functions/api', apiRouter);
netlifyApp.use('/', apiRouter);

export const handler = serverless(netlifyApp);
