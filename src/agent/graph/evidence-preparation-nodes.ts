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
    const documentHitCount = state.toolResults
      .filter((result) => result.kind === 'documents')
      .reduce((count, result) => count + (Array.isArray((result.result as any)?.hits) ? (result.result as any).hits.length : 0), 0);
    const evidence = createEvidencePackage({
      requestId: state.requestId,
      scope: { tenantId: state.principal.tenantId, userId: state.principal.userId },
      toolResults: state.toolResults,
      history: state.history,
    });
    const acceptedDocumentEvidence = evidence.items.filter((item) => item.type === 'document').length;
    console.info(JSON.stringify({
      event: 'agent_evidence_collection',
      requestId: state.requestId,
      route: state.route,
      retrievedDocumentHitCount: documentHitCount,
      acceptedDocumentEvidenceCount: acceptedDocumentEvidence,
      rejectedDocumentEvidenceCount: Math.max(0, documentHitCount - acceptedDocumentEvidence),
    }));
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
      evidence,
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
    const startedAt = performance.now();
    const prepared = validateEvidencePackage({
      evidence: state.evidence!,
      bindings: state.bindings,
      tenantId: state.principal.tenantId,
      userId: state.principal.userId,
      requireEvidence: state.route === 'workspace' && state.plan?.operation !== 'clarify',
    });
    console.info(JSON.stringify({
      event: 'agent_evidence_validation',
      requestId: state.requestId,
      route: state.route,
      readiness: prepared.readiness,
      acceptedEvidenceCount: prepared.readiness === 'authorized' ? state.evidence!.items.filter((item) => item.type !== 'conversation-context').length : 0,
      rejectedEvidenceCount: prepared.readiness === 'invalid' ? state.evidence!.items.filter((item) => item.type !== 'conversation-context').length : 0,
      rejectionReasons: prepared.issues,
      durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
    }));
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
