import React, { useState, useEffect } from 'react';
import { VTU_SUBJECTS, VTUSubject } from './data/vtuData';
import { AskQuestionOptions, ChatMessage, ChatSession, PrepMode, QueryMode, VTUScheme } from './types';
import { Sidebar } from './components/Sidebar';
import { ChatArea } from './components/ChatArea';
import { PdfLibraryModal } from './components/PdfLibraryModal';
import { LoginPage } from './components/LoginPage';

export default function App() {
  const defaultBCS501 = VTU_SUBJECTS.find((s) => s.id === 'bcs501') || VTU_SUBJECTS[0];
  const [currentSubject, setCurrentSubject] = useState<VTUSubject>(defaultBCS501);
  const [selectedModule, setSelectedModule] = useState<number | 'all'>('all');
  const [prepMode, setPrepMode] = useState<PrepMode>('passing');
  const [queryMode, setQueryMode] = useState<QueryMode>('exam');
  const [scheme, setScheme] = useState<VTUScheme>('2022 Scheme');
  const [showDashboard, setShowDashboard] = useState<boolean>(true);

  // Chat sessions state
  const [sessions, setSessions] = useState<ChatSession[]>(() => {
    const saved = localStorage.getItem('vtuground_sessions_v5');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch {
        // fallback
      }
    }
    const initialId = 'session-1';
    return [
      {
        id: initialId,
        title: 'Workspace Textbooks Q&A',
        subjectId: 'bcs501',
        moduleId: 'all',
        scheme: '2022 Scheme',
        prepMode: 'passing',
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ];
  });

  const [currentSessionId, setCurrentSessionId] = useState<string>(
    sessions[0]?.id || 'session-1'
  );
  const [isLoading, setIsLoading] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);
  const [isAuthenticated, setIsAuthenticated] = useState(false);

  // Modals & Panels
  const [isPdfLibraryOpen, setIsPdfLibraryOpen] = useState(false);
  const [isSidebarOpenMobile, setIsSidebarOpenMobile] = useState(false);

  // Persist sessions
  useEffect(() => {
    localStorage.setItem('vtuground_sessions_v5', JSON.stringify(sessions));
  }, [sessions]);

  useEffect(() => {
    fetch('/api/auth/session')
      .then((response) => response.json())
      .then((data) => setIsAuthenticated(Boolean(data.authenticated)))
      .catch(() => setIsAuthenticated(false))
      .finally(() => setAuthChecked(true));
  }, []);

  // Current session messages
  const activeSession = sessions.find((s) => s.id === currentSessionId) || sessions[0];
  const messages = activeSession ? activeSession.messages : [];

  // Keyboard shortcut Ctrl+K / Cmd+K for new chat
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        handleNewChat();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentSubject, selectedModule, scheme, prepMode]);

  const handleNewChat = () => {
    const newId = `session-${Date.now()}`;
    const newSession: ChatSession = {
      id: newId,
      title: `${currentSubject.code} ${selectedModule === 'all' ? 'All Modules' : `Mod ${selectedModule}`}`,
      subjectId: currentSubject.id,
      moduleId: selectedModule,
      scheme,
      prepMode,
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    setSessions((prev) => [newSession, ...prev]);
    setCurrentSessionId(newId);
    setShowDashboard(true);
  };

  const handleDeleteSession = (id: string) => {
    setSessions((prev) => {
      const filtered = prev.filter((s) => s.id !== id);
      if (filtered.length === 0) {
        const fallbackId = `session-${Date.now()}`;
        return [
          {
            id: fallbackId,
            title: `${currentSubject.code} New Query`,
            subjectId: currentSubject.id,
            moduleId: selectedModule,
            scheme,
            prepMode,
            messages: [],
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        ];
      }
      return filtered;
    });

    if (currentSessionId === id) {
      const remaining = sessions.filter((s) => s.id !== id);
      if (remaining.length > 0) {
        setCurrentSessionId(remaining[0].id);
      }
    }
  };

  const handleClearChat = () => {
    setSessions((prev) =>
      prev.map((s) => (s.id === currentSessionId ? { ...s, messages: [] } : s))
    );
    setShowDashboard(true);
  };

  const handleSendMessage = async (text: string, options?: AskQuestionOptions) => {
    if (!text.trim() || isLoading) return;

    const effectiveQueryMode: QueryMode = options?.queryMode || queryMode;
    const effectiveModule: number | 'all' =
      options?.moduleOverride !== undefined ? options.moduleOverride : selectedModule;
    const effectiveDoubtCategory = options?.doubtCategory;

    if (options?.queryMode) {
      setQueryMode(options.queryMode);
    }
    if (options?.moduleOverride !== undefined) {
      setSelectedModule(options.moduleOverride);
    }

    setShowDashboard(false);

    const userMsg: ChatMessage = {
      id: `msg-${Date.now()}`,
      sender: 'user',
      text,
      timestamp: Date.now(),
      subjectId: currentSubject.id,
      moduleId: effectiveModule,
      queryMode: effectiveQueryMode,
      doubtCategory: effectiveDoubtCategory,
    };

    const updatedMessages = [...messages, userMsg];
    let newTitle = activeSession.title;
    if (messages.length === 0) {
      newTitle = text.slice(0, 36) + (text.length > 36 ? '...' : '');
    }

    setSessions((prev) =>
      prev.map((s) =>
        s.id === currentSessionId
          ? {
              ...s,
              title: newTitle,
              messages: updatedMessages,
              updatedAt: Date.now(),
            }
          : s
      )
    );

    setIsLoading(true);

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: updatedMessages,
          subjectId: currentSubject.code,
          subjectName: currentSubject.name,
          moduleId: effectiveModule,
          examScheme: scheme,
          targetMode: prepMode,
          queryMode: effectiveQueryMode,
          doubtCategory: effectiveDoubtCategory,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Server returned an error generating response.');
      }

      const data = await res.json();
      const assistantReply: ChatMessage = {
        id: `msg-${Date.now() + 1}`,
        sender: 'assistant',
        text: data.text,
        timestamp: Date.now(),
        subjectId: currentSubject.id,
        moduleId: effectiveModule,
        queryMode: effectiveQueryMode,
        citations: data.citations || [],
        quiz: data.quiz || undefined,
      };

      setSessions((prev) =>
        prev.map((s) =>
          s.id === currentSessionId
            ? {
                ...s,
                messages: [...s.messages, assistantReply],
                updatedAt: Date.now(),
              }
            : s
        )
      );
    } catch (error: any) {
      const errorMsg: ChatMessage = {
        id: `msg-err-${Date.now()}`,
        sender: 'assistant',
        text: `⚠️ **VTU Grounding Error**: ${error.message || 'Could not connect to the academic engine.'}\n\nPlease check your question or verify that the topic pertains to the VTU syllabus.`,
        timestamp: Date.now(),
      };

      setSessions((prev) =>
        prev.map((s) =>
          s.id === currentSessionId
            ? {
                ...s,
                messages: [...s.messages, errorMsg],
                updatedAt: Date.now(),
              }
            : s
        )
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleLogin = async (username: string, password: string) => {
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Sign-in failed.');
    setIsAuthenticated(true);
  };

  const handleSignup = async (username: string, password: string) => {
    const response = await fetch('/api/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Account creation failed.');
    setIsAuthenticated(true);
  };

  const handleLogout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    setIsAuthenticated(false);
  };

  if (!authChecked) {
    return <div className="flex min-h-screen items-center justify-center bg-slate-100 text-sm text-slate-600">Checking session...</div>;
  }
  if (!isAuthenticated) return <LoginPage onLogin={handleLogin} onSignup={handleSignup} />;

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-50 font-sans text-slate-900">
      {/* Sidebar */}
      <Sidebar
        currentSubject={currentSubject}
        onSelectSubject={(sub) => {
          setCurrentSubject(sub);
          setSelectedModule('all');
        }}
        selectedModule={selectedModule}
        onSelectModule={setSelectedModule}
        prepMode={prepMode}
        onSelectPrepMode={setPrepMode}
        scheme={scheme}
        onSelectScheme={setScheme}
        sessions={sessions}
        currentSessionId={currentSessionId}
        onSelectSession={(id) => {
          setCurrentSessionId(id);
          const target = sessions.find((s) => s.id === id);
          setShowDashboard(!target || target.messages.length === 0);
        }}
        onNewChat={handleNewChat}
        onDeleteSession={handleDeleteSession}
        onOpenBlueprint={() => setIsPdfLibraryOpen(true)}
        onOpenResources={() => setIsPdfLibraryOpen(true)}
        showDashboard={showDashboard || messages.length === 0}
        onShowDashboard={() => setShowDashboard(true)}
        isOpenMobile={isSidebarOpenMobile}
        onToggleMobile={() => setIsSidebarOpenMobile((prev) => !prev)}
      />

      {/* Main Chat & Dashboard Workstation */}
      <ChatArea
        currentSubject={currentSubject}
        selectedModule={selectedModule}
        queryMode={queryMode}
        onSelectQueryMode={setQueryMode}
        messages={messages}
        isLoading={isLoading}
        onSendMessage={handleSendMessage}
        onClearChat={handleClearChat}
        onToggleSidebarMobile={() => setIsSidebarOpenMobile(true)}
        onOpenPdfLibrary={() => setIsPdfLibraryOpen(true)}
        onLogout={handleLogout}
      />

      <PdfLibraryModal isOpen={isPdfLibraryOpen} onClose={() => setIsPdfLibraryOpen(false)} />
    </div>
  );
}
