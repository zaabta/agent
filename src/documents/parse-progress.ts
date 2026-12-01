export type ParseProgressStage =
  | 'page_inspection'
  | 'native_extraction'
  | 'pdf_rendering'
  | 'ocr_extraction'
  | 'hybrid_extraction'
  | 'vision_extraction';

export type ParseProgressEvent = {
  stage: ParseProgressStage;
  status: 'in_progress' | 'completed';
  completedUnits: number;
  totalUnits: number;
  unit: 'pages';
};

export type ParseProgressCallback = (event: ParseProgressEvent) => Promise<void> | void;
