import { buildVercelStaging } from './vercel-staging.mts';
console.log(JSON.stringify(await buildVercelStaging(process.env)));
