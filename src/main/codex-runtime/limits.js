'use strict';
const REVIEW_INFERENCE_TIMEOUT_MS=540000;
const REVIEW_RENDEZVOUS_TIMEOUT_MS=570000;
const MCP_TOOL_TIMEOUT_SEC=600;
function oneShotTimeoutMs({override,purpose,hasSourceDocuments=false}={}) {
  if(['writing_candidate_review','narrative_review','roleplay_setup','roleplay_setup_personal','roleplay_requirements','roleplay_director','roleplay_resolution_review','roleplay_personal_input_review','roleplay_local_repair_review','roleplay_author','roleplay_composition'].includes(purpose))return Math.min(override??REVIEW_INFERENCE_TIMEOUT_MS,REVIEW_INFERENCE_TIMEOUT_MS);
  return override??(hasSourceDocuments?1800000:purpose==='import_extraction'?600000:180000);
}
module.exports={MAX_PATCH_RESOURCES:64,REVIEW_INFERENCE_TIMEOUT_MS,REVIEW_RENDEZVOUS_TIMEOUT_MS,MCP_TOOL_TIMEOUT_SEC,oneShotTimeoutMs};
