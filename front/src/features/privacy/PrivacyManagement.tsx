import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, LoaderCircle, Pencil, Plus, Search, ShieldCheck, Trash2, X } from 'lucide-react';
import { api, ApiError, type PrivacyPolicy } from '../../lib/api/client';
import { useAuth } from '../../lib/auth/AuthProvider';
import { privacyLocale, privacyText } from './privacy.i18n';
import { loadPrivacyDocuments, safeEndpoint } from './privacy.data';

const mandatory = [
  'PUBLIC',
  'INTERNAL',
  'PERSONAL',
  'CONFIDENTIAL',
  'RESTRICTED',
  'SECRET',
  'AGGREGATE',
  'UNKNOWN',
] as const;
type Draft = Omit<PrivacyPolicy, 'id'>;
const emptyDraft: Draft = { name: '', enabled: true, action: 'MASK' };

export function PrivacyManagement() {
  const locale = privacyLocale();
  const t = privacyText[locale];
  const auth = useAuth();
  const sessionTenantId = auth.session?.identity.tenantId || '';
  const client = useQueryClient();
  const [scope, setScope] = useState<'tenant' | 'global'>(() => (sessionTenantId ? 'tenant' : 'global'));
  const [selectedTenantId, setSelectedTenantId] = useState('');
  const scopeId = scope === 'tenant' ? sessionTenantId || selectedTenantId || undefined : undefined;
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [draft, setDraft] = useState<Draft | PrivacyPolicy | null>(null);
  const [termsInput, setTermsInput] = useState<string[] | null>(null);
  const [newTerm, setNewTerm] = useState('');
  const [termSearch, setTermSearch] = useState('');
  const [notice, setNotice] = useState('');
  const key = ['privacy-configuration', scope, scopeId ?? 'unselected'];
  const config = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api.privacyConfiguration(scopeId, signal),
    enabled: scope === 'global' || !!scopeId,
  });
  const diagnostics = useQuery({
    queryKey: ['privacy-diagnostics', scope, scopeId ?? 'unselected'],
    queryFn: ({ signal }) => api.privacyDiagnostics(scopeId, signal),
    enabled: scope === 'global' || !!scopeId,
    refetchInterval: 30000,
  });
  const docs = useQuery({
    queryKey: ['privacy-documents', 'global'],
    queryFn: ({ signal }) => loadPrivacyDocuments(undefined, signal),
  });
  const roles = useQuery({
    queryKey: ['llm-role-configurations'],
    queryFn: ({ signal }) => api.llmRoleConfigurations(signal),
  });
  const savePolicy = useMutation({
    mutationFn: (value: Draft | PrivacyPolicy) =>
      'id' in value
        ? api.updatePrivacyPolicy(value.id, value, scopeId)
        : api.createPrivacyPolicy(value, scopeId),
    onSuccess: (data) => {
      client.setQueryData(key, data);
      setDraft(null);
      setNotice(t.policySaved);
    },
    onError: () => setNotice(t.policyError),
  });
  const togglePolicy = useMutation({
    mutationFn: ({ policy, enabled }: { policy: PrivacyPolicy; enabled: boolean }) =>
      enabled
        ? api.updatePrivacyPolicy(policy.id, { enabled: true }, scopeId)
        : api.disablePrivacyPolicy(policy.id, scopeId),
    onSuccess: (data) => {
      client.setQueryData(key, data);
      setNotice(t.policySaved);
    },
    onError: () => setNotice(t.policyError),
  });
  const saveTerms = useMutation({
    mutationFn: (values: string[]) => api.updatePrivacyTerms(values, scopeId),
    onSuccess: (data) => {
      client.setQueryData(key, data);
      setTermsInput(null);
      setNewTerm('');
      setNotice(t.termSaved);
    },
    onError: () => setNotice(t.termError),
  });
  const policies = config.data?.rules ?? [];
  const visiblePolicies = useMemo(
    () =>
      policies.filter(
        (p) =>
          (!filter || p.classification === filter) &&
          `${p.name} ${p.action} ${p.source ?? ''}`.toLowerCase().includes(search.toLowerCase()),
      ),
    [policies, filter, search],
  );
  const terms = termsInput ?? config.data?.sensitiveTerms ?? [];
  const visibleTerms = terms.filter((term) => term.toLowerCase().includes(termSearch.toLowerCase()));
  const distribution = useMemo(
    () =>
      (docs.data ?? []).reduce<Record<string, number>>((counts, doc) => {
        if (scopeId && doc.tenantId !== scopeId) return counts;
        counts[doc.privacyClassification] = (counts[doc.privacyClassification] ?? 0) + 1;
        return counts;
      }, {}),
    [docs.data, scopeId],
  );
  const tenantIds = [...new Set((docs.data ?? []).map((doc) => doc.tenantId))];
  const classifications = config.data?.classifications ?? [];
  const roleRows = roles.data
    ? ([
        [t.roleRouter, roles.data.router],
        [t.rolePlanner, roles.data.planner],
        [t.roleAnswer, roles.data.answer],
      ] as const)
    : [];
  const providers = config.data?.providerTrust.externalProviders ?? [];
  const selectableDocuments = (docs.data ?? []).filter((doc) => !scopeId || doc.tenantId === scopeId);
  const sourceValues = [...new Set(policies.flatMap((policy) => (policy.source ? [policy.source] : [])))];
  const updateDraft = (field: keyof Draft, value: string | boolean | string[]) =>
    setDraft((current) => (current ? { ...current, [field]: value } : current));
  function submitPolicy(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    const normalized = { ...draft } as Draft | PrivacyPolicy;
    normalized.name = normalized.name.trim();
    for (const key of [
      'classification',
      'source',
      'sourceId',
      'provider',
      'purpose',
      'documentClassification',
      'fieldPath',
      'providerTrust',
      'tenantId',
    ] as const) {
      if (normalized[key] === '') delete normalized[key];
    }
    normalized.terms = normalized.terms?.map((term) => term.trim()).filter(Boolean);
    if (
      normalized.terms &&
      (normalized.terms.length > 50 || normalized.terms.some((term) => term.length > 200))
    ) {
      setNotice(t.termsInvalid);
      return;
    }
    savePolicy.mutate(normalized);
  }
  function addTerm() {
    const value = newTerm.trim();
    if (!value) {
      setNotice(t.emptyTerm);
      return;
    }
    if (terms.length >= 1000) {
      setNotice(t.termLimit);
      return;
    }
    if (terms.some((term) => term.trim().toLocaleLowerCase() === value.toLocaleLowerCase())) {
      setNotice(t.duplicateTerm);
      return;
    }
    setTermsInput([...terms, value]);
    setNewTerm('');
    setNotice('');
  }
  if (config.isError)
    return (
      <section className="panel privacy-panel">
        <p role="alert">
          {config.error instanceof ApiError && config.error.status === 403 ? t.accessDenied : t.loadError}
        </p>
        <button className="button secondary" onClick={() => void config.refetch()}>
          {t.retry}
        </button>
      </section>
    );

  return (
    <div className="privacy-page">
      <div className="page-intro">
        <div>
          <div className="eyebrow">SETTINGS</div>
          <h1>{t.title}</h1>
          <p>{t.description}</p>
        </div>
        <label className="privacy-scope">
          {t.scopeHelp}
          <select
            value={scope}
            onChange={(e) => {
              if ((termsInput || draft || newTerm) && !window.confirm(t.scopeChangeConfirm)) return;
              setTermsInput(null);
              setDraft(null);
              setNewTerm('');
              setScope(e.target.value as 'tenant' | 'global');
            }}
          >
            <option value="tenant" disabled={!sessionTenantId && !tenantIds.length}>
              {t.tenantScope}
            </option>
            <option value="global">{t.globalScope}</option>
          </select>
          {scope === 'tenant' && !sessionTenantId && (
            <select
              aria-label={t.tenantScope}
              value={selectedTenantId}
              onChange={(e) => {
                if ((termsInput || draft || newTerm) && !window.confirm(t.scopeChangeConfirm)) return;
                setTermsInput(null);
                setDraft(null);
                setNewTerm('');
                setSelectedTenantId(e.target.value);
              }}
            >
              <option value="">{t.tenantScope}</option>
              {tenantIds.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          )}
        </label>
      </div>
      {scope === 'tenant' && !scopeId && (
        <p className="privacy-notice" role="status">
          {t.tenantScope}: {t.unavailable}
        </p>
      )}
      {notice && (
        <p className="privacy-notice" role="status">
          {notice}
        </p>
      )}
      <section className="privacy-stat-grid">
        <article className="panel privacy-stat">
          <ShieldCheck />
          <span>{t.configuration}</span>
          <strong>{config.isSuccess ? t.configurationLoaded : t.loading}</strong>
          <small>{t.runtimeStatus}</small>
        </article>
        <article className="panel privacy-stat">
          <span>{t.activePolicies}</span>
          <strong>{config.data?.rules.filter((p) => p.enabled).length ?? '—'}</strong>
        </article>
        <article className="panel privacy-stat">
          <span>{t.disabledPolicies}</span>
          <strong>{config.data?.rules.filter((p) => !p.enabled).length ?? '—'}</strong>
        </article>
        <article className="panel privacy-stat">
          <span>{t.sensitiveTerms}</span>
          <strong>{config.data?.sensitiveTerms.length ?? '—'}</strong>
        </article>
      </section>
      <div className="privacy-columns">
        <section className="panel privacy-panel">
          <div className="panel-heading">
            <div>
              <h3>{t.classificationDistribution}</h3>
              <p>{t.classifiedDocuments}</p>
            </div>
          </div>
          {docs.isPending ? (
            <p>{t.loading}</p>
          ) : docs.isError ? (
            <p>{t.unavailable}</p>
          ) : (
            <div className="privacy-distribution">
              {classifications.map((kind) => (
                <div key={kind}>
                  <span>{t.classificationNames[kind as keyof typeof t.classificationNames] ?? kind}</span>
                  <strong>{distribution[kind] ?? 0}</strong>
                </div>
              ))}
            </div>
          )}
        </section>
        <section className="panel privacy-panel">
          <div className="panel-heading">
            <div>
              <h3>{t.providerTrust}</h3>
              <p>{t.role}</p>
            </div>
          </div>
          {!roles.data ? (
            <p>{roles.isError ? t.unavailable : t.loading}</p>
          ) : (
            <div className="privacy-role-table">
              {roleRows.map(([label, role]) => {
                const local = role.provider.toLowerCase() === 'ollama';
                const status = local
                  ? config.data?.providerTrust.trusted
                    ? t.localTrusted
                    : t.localUntrusted
                  : providers.includes(role.provider)
                    ? t.externalProtected
                    : t.unavailable;
                return (
                  <div key={label}>
                    <b>{label}</b>
                    <span>
                      {role.provider} · {role.modelId}
                    </span>
                    <small>{status}</small>
                    {local && config.data?.providerTrust.effectiveEndpoint && (
                      <small>
                        {t.endpoint}:{' '}
                        {safeEndpoint(config.data.providerTrust.effectiveEndpoint) || t.unavailable}
                      </small>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
      <section className="panel privacy-panel">
        <div className="panel-heading">
          <div>
            <h3>{t.privacyActivity}</h3>
            <p>{t.activityUnavailable}</p>
          </div>
        </div>
        <div className="privacy-unavailable">
          {t.localFallback}
        </div>
        {diagnostics.isLoading ? (
          <div className="privacy-unavailable">{t.loading}</div>
        ) : diagnostics.isError ? (
          <div className="privacy-unavailable">{t.unavailable}</div>
        ) : diagnostics.data?.length ? (
          <div className="privacy-diagnostic-list">
            {diagnostics.data.map((item) => (
              <article className="privacy-diagnostic-row" key={`${item.createdAt}:${item.requestId ?? 'unknown'}`}>
                <div>
                  <b>{new Date(item.createdAt).toLocaleString(locale === 'tr' ? 'tr-TR' : 'en-US')}</b>
                  <small>{t.request}: {item.requestId ?? '—'} · {t.stage}: {item.executionStage}</small>
                </div>
                <div>
                  <b>{item.policyDecision} · {item.providerTrust}</b>
                  <small>{t.evidence}: {item.evidenceCounts.total} ({item.evidenceCounts.documents} {t.documentEvidence}, {item.evidenceCounts.registeredTools} {t.toolEvidence}, {item.evidenceCounts.structured} {t.structuredEvidence})</small>
                  <small>{t.masked}: {item.maskedValueCount} · {t.restored}: {item.restoredValueCount} · {t.redacted}: {item.redactedValueCount} · {t.blocked}: {item.blockedRequestCount} · {t.duration}: {item.durationMs} {t.millisecondUnit}</small>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="privacy-unavailable">{t.noDiagnostics}</div>
        )}
      </section>
      <section className="panel privacy-panel">
        <div className="panel-heading">
          <div>
            <h3>{t.mandatory}</h3>
            <p>{t.mandatoryHelp}</p>
          </div>
        </div>
        <div className="privacy-mandatory">
          {mandatory.map((kind) => (
            <div key={kind}>
              <b>{t.classificationNames[kind]}</b>
              <span>{t.mandatoryRows[kind]}</span>
            </div>
          ))}
        </div>
      </section>
      <section className="panel privacy-panel">
        <div className="panel-heading">
          <div>
            <h3>{t.policies}</h3>
          </div>
          <button
            className="button primary"
            disabled={!config.data}
            onClick={() => setDraft({ ...emptyDraft })}
          >
            <Plus size={15} />
            {t.addPolicy}
          </button>
        </div>
        <div className="privacy-filters">
          <label>
            <Search size={15} />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t.policySearch} />
          </label>
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">{t.allClassifications}</option>
            {classifications.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </div>
        {draft && (
          <form className="privacy-form" onSubmit={submitPolicy}>
            <label>
              {t.policyName}
              <input
                required
                maxLength={120}
                value={draft.name}
                onChange={(e) => updateDraft('name', e.target.value)}
              />
            </label>
            <label>
              {t.classification}
              <select
                value={draft.classification ?? ''}
                onChange={(e) => updateDraft('classification', e.target.value)}
              >
                <option value="">—</option>
                {classifications.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <label>
              {t.action}
              <select required value={draft.action} onChange={(e) => updateDraft('action', e.target.value)}>
                {(config.data?.actions ?? []).map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <label>
              {t.source}
              <input
                list="privacy-evidence-sources"
                value={draft.source ?? ''}
                onChange={(e) => updateDraft('source', e.target.value)}
                maxLength={80}
              />
              <datalist id="privacy-evidence-sources">
                {sourceValues.map((value) => (
                  <option key={value} value={value} />
                ))}
              </datalist>
              <small>{t.sourceHelp}</small>
            </label>
            <label>
              {t.documentClassification}
              <select
                value={draft.documentClassification ?? ''}
                onChange={(e) => updateDraft('documentClassification', e.target.value)}
              >
                <option value="">—</option>
                {classifications.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <label>
              {t.sourceDocument}
              <select value={draft.sourceId ?? ''} onChange={(e) => updateDraft('sourceId', e.target.value)}>
                <option value="">—</option>
                {selectableDocuments.map((doc) => <option key={doc.id} value={doc.id}>{doc.filename} ({doc.id})</option>)}
              </select>
            </label>
            <label>
              {t.disclosureProvider}
              <select value={draft.provider ?? ''} onChange={(e) => updateDraft('provider', e.target.value)}>
                <option value="">—</option>
                {providers.map((provider) => <option key={provider}>{provider}</option>)}
              </select>
            </label>
            <label>
              {t.disclosurePurpose}
              <select value={draft.purpose ?? ''} onChange={(e) => updateDraft('purpose', e.target.value)}>
                <option value="">—</option>
                {(config.data?.purposes ?? []).map((purpose) => <option key={purpose}>{purpose}</option>)}
              </select>
            </label>
            <p className="privacy-form-wide">{t.unknownApprovalHelp}</p>
            <label>
              {t.fieldPath}
              <input
                value={draft.fieldPath ?? ''}
                onChange={(e) => updateDraft('fieldPath', e.target.value)}
                maxLength={200}
              />
            </label>
            <label>
              {t.providerTrustFilter}
              <select
                value={draft.providerTrust ?? ''}
                onChange={(e) => updateDraft('providerTrust', e.target.value)}
              >
                <option value="">{t.allProviders}</option>
                <option value="LOCAL">LOCAL</option>
                <option value="EXTERNAL">EXTERNAL</option>
              </select>
            </label>
            <label>
              {t.tenantRule}
              <input
                value={draft.tenantId ?? ''}
                onChange={(e) => updateDraft('tenantId', e.target.value)}
                maxLength={120}
              />
            </label>
            <label className="privacy-form-wide">
              {t.terms}
              <textarea
                value={(draft.terms ?? []).join('\n')}
                onChange={(e) => updateDraft('terms', e.target.value.split('\n'))}
                maxLength={3000}
              />
              <small>{t.termsHelp}</small>
            </label>
            <label className="privacy-checkbox">
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(e) => updateDraft('enabled', e.target.checked)}
              />
              {t.enabled}
            </label>
            <div className="privacy-form-actions">
              <button className="button primary" disabled={savePolicy.isPending}>
                <Check size={15} />
                {t.save}
              </button>
              <button type="button" className="button secondary" onClick={() => setDraft(null)}>
                <X size={15} />
                {t.cancel}
              </button>
            </div>
          </form>
        )}
        <div className="privacy-policy-list">
          {visiblePolicies.map((policy) => (
            <div key={policy.id}>
              <div>
                <b>{policy.name}</b>
                <small>
                  {policy.classification ?? '—'} · {policy.action} · {policy.source ?? t.allSources}
                  {policy.sourceId ? ` · ${policy.sourceId}` : ''}
                  {policy.provider ? ` · ${policy.provider}` : ''}
                  {policy.purpose ? ` · ${policy.purpose}` : ''}
                </small>
              </div>
              <span>{policy.enabled ? t.enabled : t.disabled}</span>
              <button className="icon-button" aria-label={t.edit} onClick={() => setDraft({ ...policy })}>
                <Pencil size={15} />
              </button>
              <button
                className="button secondary"
                disabled={togglePolicy.isPending}
                onClick={() => {
                  if (!policy.enabled || window.confirm(t.disablePolicyConfirm))
                    togglePolicy.mutate({ policy, enabled: !policy.enabled });
                }}
              >
                {policy.enabled ? t.disable : t.enable}
              </button>
            </div>
          ))}
          {!visiblePolicies.length && <p>{t.noPolicies}</p>}
        </div>
      </section>
      <section className="panel privacy-panel">
        <div className="panel-heading">
          <div>
            <h3>{t.sensitiveTermTitle}</h3>
            <p>{t.sensitiveTermHelp}</p>
          </div>
        </div>
        <div className="privacy-filters">
          <label>
            <Search size={15} />
            <input
              value={termSearch}
              onChange={(e) => setTermSearch(e.target.value)}
              placeholder={t.termSearch}
            />
          </label>
        </div>
        <div className="privacy-term-add">
          <input
            value={newTerm}
            onChange={(e) => setNewTerm(e.target.value)}
            placeholder={t.termPlaceholder}
            maxLength={200}
          />
          <button className="button secondary" onClick={addTerm}>
            <Plus size={15} />
            {t.addTerm}
          </button>
        </div>
        <div className="privacy-term-list">
          {visibleTerms.map((term) => (
            <div key={term}>
              <span>{term}</span>
              <button
                className="icon-button"
                aria-label={t.edit}
                onClick={() => {
                  const value = window.prompt(t.termPlaceholder, term)?.trim();
                  if (!value || value === term) return;
                  if (
                    terms.some(
                      (item) => item !== term && item.toLocaleLowerCase() === value.toLocaleLowerCase(),
                    )
                  ) {
                    setNotice(t.duplicateTerm);
                    return;
                  }
                  setTermsInput(terms.map((item) => (item === term ? value : item)));
                }}
              >
                <Pencil size={15} />
              </button>
              <button
                className="icon-button"
                aria-label={t.removeTerm}
                onClick={() => {
                  if (window.confirm(t.removeTermConfirm)) setTermsInput(terms.filter((v) => v !== term));
                }}
              >
                <Trash2 size={15} />
              </button>
            </div>
          ))}
          {!visibleTerms.length && <p>{t.noTerms}</p>}
        </div>
        {termsInput && (
          <div className="privacy-form-actions">
            <button
              className="button primary"
              disabled={saveTerms.isPending}
              onClick={() => saveTerms.mutate(terms)}
            >
              {saveTerms.isPending ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />}{' '}
              {t.saveTerms}
            </button>
            <button
              className="button secondary"
              disabled={saveTerms.isPending}
              onClick={() => setTermsInput(null)}
            >
              {t.cancel}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
