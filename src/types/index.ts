export type VTUScheme = '2022 Scheme' | '2021 Scheme' | '2018 Scheme';
export type PrepMode = 'passing' | 'distinction';
export type QueryMode = 'exam' | 'doubt';
export type DoubtCategory = 'concept' | 'numerical' | 'diagram' | 'comparison';

export interface AskQuestionOptions {
  queryMode?: QueryMode;
  doubtCategory?: DoubtCategory;
  moduleOverride?: number | 'all';
}

export interface QuizQuestion {
  question: string;
  options: string[];
  correctIndex: number;
  explanation?: string;
  citation?: PdfCitation;
}

export interface PdfCitation {
  filename: string;
  page: number;
  documentId?: string;
  imageUrl?: string;
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  timestamp: number;
  subjectId?: string;
  moduleId?: number | 'all';
  queryMode?: QueryMode;
  doubtCategory?: DoubtCategory;
  rubricExtracted?: string;
  examinerTrap?: string;
  citations?: PdfCitation[];
  quiz?: QuizQuestion[];
}

export interface ChatSession {
  id: string;
  title: string;
  subjectId: string;
  moduleId: number | 'all';
  scheme: VTUScheme;
  prepMode: PrepMode;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
}

export interface NoteAnalysisResult {
  summary: string;
  invariantsFormulas?: {
    name: string;
    formula: string;
    utility: string;
  }[];
  repetitiveQuestions?: {
    question: string;
    marks: number;
    bloomLevel: string;
    probability: string;
  }[];
  examinerTraps?: string[];
  passingPackagePriorities?: string[];
  distinctionPointers?: string[];
}
