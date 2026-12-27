import React, { useState, useRef, useEffect } from 'react';
import {
  Menu,
  ClipboardCheck,
  Send,
  Loader2,
  Sparkles,
  BookOpen,
  Copy,
  Check,
  RotateCcw,
  Printer,
  Layers,
  FileText,
  HelpCircle,
  LayoutDashboard,
  MessageSquare,
  GitBranch,
  Image as ImageIcon,
  Maximize2,
  X,
  FilePlus2,
  LogOut,
} from 'lucide-react';
import { VTUSubject } from '../data/vtuData';
import { AskQuestionOptions, ChatMessage, QueryMode } from '../types';
import { FormattedAcademicContent } from '../utils/formatUtils';

interface ChatAreaProps {
  currentSubject: VTUSubject;
  selectedModule: number | 'all';
  queryMode: QueryMode;
  onSelectQueryMode: (mode: QueryMode) => void;
  messages: ChatMessage[];
  isLoading: boolean;
  onSendMessage: (text: string, options?: AskQuestionOptions) => void;
  onClearChat: () => void;
  onToggleSidebarMobile: () => void;
  onOpenPdfLibrary: () => void;
  onLogout: () => void;
}

export const ChatArea: React.FC<ChatAreaProps> = ({
  currentSubject,
  selectedModule,
  queryMode,
  onSelectQueryMode,
  messages,
  isLoading,
  onSendMessage,
  onClearChat,
  onToggleSidebarMobile,
  onOpenPdfLibrary,
  onLogout,
}) => {
  const [inputText, setInputText] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [quizSelections, setQuizSelections] = useState<Record<string, Record<number, number>>>({});
  const [quizCount, setQuizCount] = useState(5);
  const [showQuizSetup, setShowQuizSetup] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isLoading]);

  const handleCopyMessage = (id: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!inputText.trim() || isLoading) return;
    onSendMessage(inputText);
    setInputText('');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handleInputResize = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInputText(e.target.value);
    e.target.style.height = 'auto';
    e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
  };

  const sendFollowUp = (prompt: string) => {
    const previousQuestion = [...messages].reverse().find((message) => message.sender === 'user')?.text;
    onSendMessage([prompt, previousQuestion ? `Previous question topic: ${previousQuestion}` : ''].filter(Boolean).join('\n\n'));
  };

  const quickFollowUps = [
    {
      label: 'Original Flowchart',
      prompt: 'Find the original textbook page with a relevant flowchart for this topic. Show the original page and do not draw or recreate it.',
    },
    {
      label: 'Original Diagram',
      prompt: 'Find the original textbook page with a relevant diagram for this topic. Show the original page and do not draw or recreate it.',
    },
    {
      label: 'Textbook Quiz',
      prompt: 'Create a short quiz with answers using only relevant statements in the uploaded textbook passages. Cite the source page for each answer and say when the passages do not support an answer.',
    },
    {
      label: 'Explain Simpler',
      prompt: 'Explain the previous topic more simply using only the retrieved textbook passages.',
    },
    {
      label: '10-Mark Exam Answer',
      prompt: 'Format this as a clear exam answer using only the retrieved textbook passages. Do not invent a marks rubric or draw a diagram.',
    },
  ];

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-50 overflow-hidden">
      {/* Top Header Bar */}
      <header className="h-14 border-b border-slate-200 bg-white/95 backdrop-blur-md px-4 flex items-center justify-between gap-4 shrink-0 z-10">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={onToggleSidebarMobile}
            className="md:hidden p-1.5 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 cursor-pointer shrink-0"
            aria-label="Open menu"
          >
            <Menu className="w-5 h-5" />
          </button>

          <div className="flex items-center gap-2 text-xs min-w-0">
            <span className="font-bold text-slate-950 whitespace-nowrap shrink-0">Textbook Study Chat</span>
          </div>
        </div>

        {/* Right Header Actions */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowQuizSetup((visible) => !visible)}
            disabled={isLoading}
            className="py-1.5 px-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 hover:bg-amber-100 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
            title="Configure textbook quiz"
          >
            <ClipboardCheck className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Generate Quiz</span>
          </button>
          {showQuizSetup && (
            <div className="absolute right-20 top-12 z-20 w-72 rounded-lg border border-amber-200 bg-white p-3 shadow-lg">
              <label className="block text-xs font-semibold text-slate-700">
                Questions
                <select
                  value={quizCount}
                  onChange={(event) => setQuizCount(Number(event.target.value))}
                  className="mt-1.5 h-9 w-full rounded-md border border-slate-200 px-2.5 text-xs font-normal outline-none focus:border-amber-400"
                >
                  {[5, 10, 15, 20].map((count) => <option key={count} value={count}>{count} questions</option>)}
                </select>
              </label>
              <button
                type="button"
                disabled={isLoading}
                onClick={() => {
                  const previousUserQuestion = [...messages].reverse().find((message) => message.sender === 'user')?.text || 'the previous conversation topic';
                  onSendMessage(`Generate ${quizCount} MCQs about the following conversation topic: ${previousUserQuestion}. Include four choices for each question, exactly one correct choice, source page markers, and a Reveal Answers section.`);
                  setShowQuizSetup(false);
                }}
                className="mt-3 h-9 w-full rounded-md bg-amber-600 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
              >
                Generate {quizCount}-Question Quiz
              </button>
            </div>
          )}

          <button type="button" onClick={onLogout} className="rounded-lg p-2 text-slate-500 transition-colors hover:bg-slate-100 hover:text-rose-700" title="Sign out" aria-label="Sign out">
            <LogOut className="h-4 w-4" />
          </button>

          {messages.length > 0 && (
            <>
              <button
                onClick={() => window.print()}
                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                title="Print Answers"
              >
                <Printer className="w-4 h-4" />
              </button>

              <button
                onClick={onClearChat}
                className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                title="Start Fresh"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
            </>
          )}
        </div>
      </header>

      {/* Main Scroll Container: Decorative Dashboard OR Chat Thread */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">
        {/* Message Thread */}
          <div className="max-w-3xl mx-auto space-y-6">
            {messages.map((msg, msgIdx) => {
              const precedingUserMessage = msg.sender === 'assistant'
                ? [...messages.slice(0, msgIdx)].reverse().find((message) => message.sender === 'user')?.text || ''
                : '';
              const isOriginalFigureRequest = /\b(diagram|figure|flowchart|chart|illustration|draw|show me|image|picture|visual|plot|sketch)\b/i.test(precedingUserMessage);

              return (
                <div
                  key={msg.id}
                  className={`flex gap-3 sm:gap-4 ${
                    msg.sender === 'user' ? 'justify-end' : 'justify-start'
                  }`}
                >
                  {msg.sender === 'assistant' && (
                    <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-indigo-600 to-violet-600 flex items-center justify-center text-white shrink-0 shadow-xs">
                      <Sparkles className="w-4 h-4" />
                    </div>
                  )}

                  <div
                    className={`max-w-[90%] sm:max-w-[84%] rounded-2xl px-4 py-3.5 ${
                      msg.sender === 'user'
                        ? 'bg-indigo-600 text-white rounded-tr-xs shadow-xs'
                        : 'bg-white border border-slate-200 text-slate-800 rounded-tl-xs shadow-xs'
                    }`}
                  >
                    {msg.sender === 'assistant' ? (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between border-b border-slate-100 pb-2 text-[11px] text-slate-500">
                          <span
                            className={`font-semibold flex items-center gap-1.5 ${
                              msg.queryMode === 'doubt' ? 'text-emerald-700' : 'text-indigo-700'
                            }`}
                          >
                            {msg.queryMode === 'doubt'
                              ? 'Textbook-Referred Doubt Answer'
                              : 'VTU Step-by-Step Answer'}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              onClick={() => handleCopyMessage(msg.id, msg.text)}
                              className="px-2 py-1 rounded hover:bg-slate-100 text-slate-600 hover:text-slate-900 flex items-center gap-1 transition-colors cursor-pointer"
                              title="Copy answer"
                            >
                              {copiedId === msg.id ? (
                                <>
                                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                                  <span className="text-emerald-700 font-medium">Copied</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3.5 h-3.5" />
                                  <span>Copy</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>

                        <FormattedAcademicContent content={msg.text} />
                        {!!msg.quiz?.length && (
                          <div className="space-y-3 border-t border-slate-100 pt-3">
                            {msg.quiz.map((quizQuestion, questionIndex) => {
                              const selected = quizSelections[msg.id]?.[questionIndex];
                              const answered = selected !== undefined;
                              return (
                                <div key={`${msg.id}-quiz-${questionIndex}`} className="rounded-lg border border-slate-200 p-3">
                                  <p className="mb-2 text-xs font-semibold text-slate-900">{questionIndex + 1}. {quizQuestion.question}</p>
                                  <div className="grid gap-2 sm:grid-cols-2">
                                    {quizQuestion.options.map((option, optionIndex) => {
                                      const isCorrect = optionIndex === quizQuestion.correctIndex;
                                      const isSelected = selected === optionIndex;
                                      const optionClass = answered
                                        ? isCorrect
                                          ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                                          : isSelected
                                            ? 'border-rose-300 bg-rose-50 text-rose-900'
                                            : 'border-slate-200 bg-white text-slate-600'
                                        : 'border-slate-200 bg-white text-slate-700 hover:border-indigo-300 hover:bg-indigo-50';
                                      return (
                                        <button
                                          key={optionIndex}
                                          type="button"
                                          disabled={answered}
                                          onClick={() => setQuizSelections((current) => ({
                                            ...current,
                                            [msg.id]: { ...(current[msg.id] || {}), [questionIndex]: optionIndex },
                                          }))}
                                          className={`rounded-md border px-3 py-2 text-left text-xs font-medium transition-colors ${optionClass}`}
                                        >
                                          <span className="mr-1.5 font-bold">{String.fromCharCode(65 + optionIndex)}.</span>{option}
                                        </button>
                                      );
                                    })}
                                  </div>
                                  {answered && (
                                    <p className={`mt-2 text-[11px] font-semibold ${selected === quizQuestion.correctIndex ? 'text-emerald-700' : 'text-rose-700'}`}>
                                      {selected === quizQuestion.correctIndex ? 'Correct' : `Correct answer: ${String.fromCharCode(65 + quizQuestion.correctIndex)}. ${quizQuestion.options[quizQuestion.correctIndex]}`}
                                    </p>
                                  )}
                                </div>
                              );
                            })}
                            {msg.quiz.length > 0 && Object.keys(quizSelections[msg.id] || {}).length === msg.quiz.length && (
                              <div className="rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-3 text-sm font-bold text-indigo-900">
                                Score: {msg.quiz.reduce((score, question, index) => score + (quizSelections[msg.id]?.[index] === question.correctIndex ? 1 : 0), 0)} / {msg.quiz.length}
                              </div>
                            )}
                          </div>
                        )}
                        {isOriginalFigureRequest && !!msg.citations?.length && (
                          <div className="space-y-2 border-t border-slate-100 pt-3">
                            <p className="text-[11px] font-semibold text-slate-700">Original textbook pages</p>
                            <div className="grid grid-cols-1 gap-3">
                              {msg.citations.map((citation, index) => (
                                <div key={`page-${citation.filename}-${citation.page}-${index}`} className="overflow-hidden border border-slate-200 bg-slate-50">
                                  {citation.imageUrl && <img src={citation.imageUrl} alt={`${citation.filename}, original textbook page ${citation.page}`} loading="lazy" className="max-h-96 w-full bg-white object-contain object-top" />}
                                  {citation.documentId && (
                                    <a href={`/api/documents/${citation.documentId}/file#page=${citation.page}`} target="_blank" rel="noreferrer" className="block border-t border-slate-200 px-2.5 py-1.5 text-[10px] font-medium text-emerald-800 hover:bg-emerald-50">
                                      {citation.filename} · original page {citation.page} · Open PDF
                                    </a>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                        {!!msg.citations?.length && (
                          <div className="border-t border-slate-100 pt-2 flex flex-wrap gap-1.5" aria-label="Textbook citations">
                            {msg.citations.map((citation, index) => (
                              <a key={`${citation.filename}-${citation.page}-${index}`} href={citation.documentId ? `/api/documents/${citation.documentId}/file#page=${citation.page}` : undefined} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded bg-emerald-50 px-2 py-1 text-[10px] font-medium text-emerald-800 hover:bg-emerald-100">
                                <FileText className="h-3 w-3" />{citation.filename} · page {citation.page}
                              </a>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-1">
                        {msg.queryMode === 'doubt' && (
                          <div className="text-[10px] font-mono font-semibold text-emerald-100 flex items-center gap-1">
                            <HelpCircle className="w-3 h-3" />
                            <span>Textbook Doubt</span>
                          </div>
                        )}
                        <p className="text-xs sm:text-[13px] leading-relaxed whitespace-pre-wrap font-medium text-white">
                          {msg.text}
                        </p>
                      </div>
                    )}
                  </div>

                  {msg.sender === 'user' && (
                    <div className="w-8 h-8 rounded-xl bg-indigo-50 border border-indigo-200 flex items-center justify-center text-[10px] font-mono text-indigo-800 font-bold shrink-0">
                      USN
                    </div>
                  )}
                </div>
              );
            })}

            {isLoading && (
              <div className="flex gap-3 sm:gap-4 justify-start">
                <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-indigo-600 to-violet-600 flex items-center justify-center text-white shrink-0">
                  <Sparkles className="w-4 h-4" />
                </div>
                <div className="bg-white border border-slate-200 rounded-2xl rounded-tl-xs px-4 py-3.5 text-xs text-slate-600 flex items-center gap-2.5 shadow-xs">
                  <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                  <span>Retrieving textbook passages and source pages...</span>
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>
      </div>

      {/* Grounded Input Footer */}
      <footer className="p-3 sm:p-4 border-t border-slate-200 bg-white/95 backdrop-blur-md shrink-0">
        <div className="max-w-3xl mx-auto space-y-2">
          {/* Input Box */}
          <form onSubmit={handleSubmit} className="relative">
            <textarea
              ref={textareaRef}
              value={inputText}
              onChange={handleInputResize}
              onKeyDown={handleKeyDown}
              placeholder="Ask a question about all your workspace textbooks..."
              rows={1}
              className={`w-full py-3 pl-4 pr-12 rounded-xl bg-slate-50 border focus:outline-none focus:bg-white text-xs sm:text-sm text-slate-900 placeholder-slate-400 resize-none max-h-40 leading-relaxed font-sans transition-colors ${
                queryMode === 'doubt'
                  ? 'border-emerald-300 hover:border-emerald-400 focus:border-emerald-600'
                  : 'border-slate-200 hover:border-slate-300 focus:border-indigo-500'
              }`}
            />
            <button
              type="submit"
              disabled={!inputText.trim() || isLoading}
              className={`absolute right-2.5 bottom-2.5 p-2 rounded-lg disabled:opacity-35 text-white transition-all cursor-pointer ${
                queryMode === 'doubt'
                  ? 'bg-emerald-600 hover:bg-emerald-700 disabled:hover:bg-emerald-600'
                  : 'bg-indigo-600 hover:bg-indigo-700 disabled:hover:bg-indigo-600'
              }`}
            >
              {isLoading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Send className="w-4 h-4" />
              )}
            </button>
          </form>

          <p className="text-[11px] text-center text-slate-500">
            Answers and quizzes use retrieved textbook passages. Diagrams show original PDF pages.
          </p>
        </div>
      </footer>

    </div>
  );
};
