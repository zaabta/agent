import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Search } from 'lucide-react';
import { api, ApiError } from '../../lib/api/client';
import { useAuth } from '../../lib/auth/AuthProvider';
import { privacyLocale, privacyText } from './privacy.i18n';
import { loadPrivacyDocuments } from './privacy.data';

export function DocumentClassifications() {
  const t = privacyText[privacyLocale()];
  const tenantId = useAuth().session?.identity.tenantId || undefined;
  const cache = useQueryClient();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [changed, setChanged] = useState<Record<string, string>>({});
  const documents = useQuery({
    queryKey: ['privacy-documents', tenantId ?? 'global'],
    queryFn: ({ signal }) => loadPrivacyDocuments(tenantId, signal),
  });
  const config = useQuery({
    queryKey: ['privacy-classifications', tenantId],
    queryFn: ({ signal }) => api.privacyConfiguration(tenantId, signal),
  });
  const update = useMutation({
    mutationFn: ({ id, value }: { id: string; value: string }) =>
      api.setPrivacyDocumentClassification(id, value, tenantId),
    onSuccess: async (_result, { id }) => {
      setChanged((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
      await cache.invalidateQueries({ queryKey: ['privacy-documents', tenantId ?? 'global'] });
    },
  });
  const rows = useMemo(
    () =>
      (documents.data ?? []).filter(
        (doc) =>
          doc.filename.toLowerCase().includes(search.toLowerCase()) &&
          (!filter || doc.privacyClassification === filter),
      ),
    [documents.data, search, filter],
  );
  return (
    <section className="panel privacy-panel privacy-documents">
      <div className="panel-heading">
        <div>
          <h3>{t.documents}</h3>
          <p>{t.documentsDescription}</p>
        </div>
      </div>
      <p className="privacy-document-help">
        {privacyLocale() === 'tr'
          ? 'Dış işleme; belge sınıflandırmasına, etkin politikalara ve sağlayıcı güvenine bağlı olarak engellenebilir veya maskelenebilir.'
          : 'External processing may be blocked or masked according to document classification, enabled policies, and provider trust.'}
      </p>
      <div className="privacy-filters">
        <label>
          <Search size={15} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t.documentSearch} />
        </label>
        <select value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">{t.allDocuments}</option>
          {(config.data?.classifications ?? []).map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
      </div>
      {documents.isPending ? (
        <p>{t.loading}</p>
      ) : documents.isError ? (
        <p role="alert">
          {documents.error instanceof ApiError && documents.error.status === 403
            ? t.accessDenied
            : t.unavailable}
        </p>
      ) : (
        <div className="privacy-document-list">
          {rows.map((doc) => (
            <div key={doc.id}>
              <span title={doc.filename}>{doc.filename}</span>
              <b className={`privacy-badge privacy-${doc.privacyClassification.toLowerCase()}`}>
                {t.classificationNames[doc.privacyClassification as keyof typeof t.classificationNames] ??
                  doc.privacyClassification}
              </b>
              <select
                aria-label={`${t.classification}: ${doc.filename}`}
                value={changed[doc.id] ?? doc.privacyClassification}
                onChange={(e) => setChanged({ ...changed, [doc.id]: e.target.value })}
              >
                {(config.data?.classifications ?? []).map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
              <button
                className="button secondary"
                disabled={
                  update.isPending || !changed[doc.id] || changed[doc.id] === doc.privacyClassification
                }
                onClick={() => update.mutate({ id: doc.id, value: changed[doc.id] })}
              >
                <Check size={14} />
                {t.save}
              </button>
            </div>
          ))}
          {!rows.length && <p>{t.noDocuments}</p>}
        </div>
      )}
      {update.isError && <p role="alert">{t.documentUpdateError}</p>}
    </section>
  );
}
