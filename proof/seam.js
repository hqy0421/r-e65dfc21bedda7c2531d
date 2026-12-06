// Compatibility facade for the shared seam / two-face split planner.
// The implementation lives in ./split.js; this module only exposes the same
// API under the seam-oriented names used by the workshop tooling and tests.
export * from './split.js';
export {
  planSignSplit as findSeam,
  planSignSplit as planSeam,
  planSignSplit as findCutSeam,
  planSignSplit as planSplit,
  planSignSplit as arrangeSeam,
  planSignSplit as splitPlate,
  planSignSplit as splitFace,
  splitSheet as seamSheet,
  splitSheet as splitProofSheet,
} from './split.js';
