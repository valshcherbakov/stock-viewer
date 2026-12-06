// Vercel Function entry point. vercel.json rewrites every /api/<route> request
// here as /api?route=<route>; the shared handler does the routing.
import { handleApiRequest } from '../server/api.js';

export default {
  fetch(request) {
    return handleApiRequest(request);
  },
};
