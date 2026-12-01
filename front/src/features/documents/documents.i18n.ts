export const documentText = {
  en: {
    removeConfirm: (name: string) => `Remove ${name} from ICN AI? Its original DTOS file will remain unchanged and available for import.`,
    remove: 'Remove from ICN AI',
    removed: (name: string) => `${name} removed from ICN AI. The original DTOS file remains unchanged.`,
    removalPending: (name: string) => `${name} is being removed from ICN AI. The original DTOS file remains unchanged.`,
    removing: 'Removal pending',
    retry: 'Retry',
    reindex: 'Reindex',
    restore: 'Restore',
    cancel: 'Cancel',
  },
  tr: {
    removeConfirm: (name: string) => `${name} ICN AI'dan kaldırılsın mı? DTOS'taki özgün dosya değişmeden kalır ve yeniden içe aktarılabilir.`,
    remove: 'ICN AI’dan kaldır',
    removed: (name: string) => `${name} ICN AI’dan kaldırıldı. DTOS'taki özgün dosya değişmedi.`,
    removalPending: (name: string) => `${name} ICN AI’dan kaldırılıyor. DTOS'taki özgün dosya değişmeden kalır.`,
    removing: 'Kaldırma bekleniyor',
    retry: 'Yeniden dene',
    reindex: 'Yeniden dizinle',
    restore: 'Geri yükle',
    cancel: 'İptal',
  },
} as const;
