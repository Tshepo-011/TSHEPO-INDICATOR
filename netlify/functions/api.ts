import serverless from 'serverless-http';
import { apiApp } from '../../server/api.ts';

export const handler = serverless(apiApp);
