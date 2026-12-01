import type { AuthPrincipal } from '../../auth/auth.types.js';
import type { GraphProgress, GraphTurn } from './graph-model-types.js';
import type { AgentPlan } from './planner-node.js';
import {
  createEvidencePackage,
  resolveEvidenceSources,
  validateEvidencePackage,
  type AgentEvidencePackage,
  type EvidenceReferenceBinding,
} from './evidence.js';
import type { ToolEvidenceResult } from '../tools/tool-registry.js';

export type EvidencePreparationState = {
  requestId: string;
  principal: AuthPrincipal;
  history: GraphTurn[];
  toolResults: ToolEvidenceResult[];
  route: 'workspace' | 'conversation';
  plan?: AgentPlan;
  evidence?: AgentEvidencePackage;
  bindings: EvidenceReferenceBinding[];
  progress?: GraphProgress;
};

export function createEvidencePreparationNodes(deps: { resolveDocumentClassifications?: (ids: string[], tenantId: string) => Promise<Map<string, string>> } = {}) {
  const evidenceCollection = async (state: EvidencePreparationState) => {
    await state.progress?.('stage', {
      stage: 'tool_execution',
      status: 'completed',
      message: 'Authorized tool execution completed',
    });
    await state.progress?.('stage', {
      stage: 'evidence_collection',
      status: 'completed',
      message: 'Evidence collected',
    });
    return {
      evidence: createEvidencePackage({
        requestId: state.requestId,
        scope: { tenantId: state.principal.tenantId, userId: state.principal.userId },
        toolResults: state.toolResults,
        history: state.history,
      }),
    };
  };

  const sourceResolution = async (state: EvidencePreparationState) => {
    const documentIds = state.evidence!.items.filter((item) => item.type === 'document').map((item) => item.citation.documentId);
    if (deps.resolveDocumentClassifications && documentIds.length) {
      const classifications = await deps.resolveDocumentClassifications([...new Set(documentIds)], state.principal.tenantId);
      for (const item of state.evidence!.items)
        if (item.type === 'document') item.privacyClassification = (classifications.get(item.citation.documentId) ?? 'UNKNOWN') as import('../../privacy/privacy-policies.js').PrivacyClassification;
    }
    const resolved = resolveEvidenceSources(state.evidence!);
    await state.progress?.('stage', {
      stage: 'source_resolution',
      status: 'completed',
      message: 'Evidence sources resolved',
    });
    return { bindings: resolved.bindings, publicBindings: resolved.bindings, persistenceSources: resolved.sources, sources: resolved.sources };
  };

  const evidenceValidation = async (state: EvidencePreparationState) => {
    const prepared = validateEvidencePackage({
      evidence: state.evidence!,
      bindings: state.bindings,
      tenantId: state.principal.tenantId,
      userId: state.principal.userId,
      requireEvidence: state.route === 'workspace' && state.plan?.operation !== 'clarify',
    });
    if (prepared.readiness === 'invalid') throw new Error('EVIDENCE_PACKAGE_INVALID');
    await state.progress?.('stage', {
      stage: 'evidence_validation',
      status: 'completed',
      message: 'Evidence authorization and provenance validated',
    });
    return {
      evidenceReadiness: prepared.readiness,
      citationValidation: prepared.readiness === 'authorized' ? ('valid' as const) : ('no-evidence' as const),
    };
  };

  return { evidenceCollection, sourceResolution, evidenceValidation };
}
