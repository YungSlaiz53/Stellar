import React, { useEffect, useMemo, useState } from 'react';
import {
  Award,
  BookOpen,
  CheckCircle2,
  Globe,
  HardDriveDownload,
  HelpCircle,
  ShieldAlert,
  Sparkles,
  WifiOff,
  Zap,
} from 'lucide-react';
import type {
  AcademyCategory,
  AcademyLanguage,
  AcademyLesson,
  BitcoinAcademyProgress,
} from '../types/farmfund';
import {
  DEFAULT_NGN_PER_BTC_FALLBACK,
  isValidBitcoinAddress,
  isValidBolt11Invoice,
  satsToBtcString,
} from '../utils/bitcoinLogic';
import { apiFetch, apiJson } from '../utils/apiClient';
import academyHeroImg from '../assets/images/academy_bitcoin_farming_1796058117305.jpg';

const ACADEMY_CACHE_KEY = 'farmfund_academy_cache_v1';
const ACADEMY_LOCAL_PROGRESS_KEY = 'farmfund_academy_local_progress_v1';

interface BitcoinAcademyProps {
  userId?: string;
  userName?: string;
  initialLessons?: AcademyLesson[];
  initialProgress?: BitcoinAcademyProgress[];
  onProgressUpdated?: () => Promise<void> | void;
  onRequestSignUp?: () => void;
}

const CATEGORIES: ('All' | AcademyCategory)[] = [
  'All',
  'Bitcoin Basics',
  'Wallets & Keys',
  'Lightning & Payments',
  'Safety & Pricing',
  'Agriculture & Commerce',
];

export const BitcoinAcademy: React.FC<BitcoinAcademyProps> = ({
  userId,
  userName,
  initialLessons,
  initialProgress,
  onProgressUpdated,
  onRequestSignUp,
}) => {
  const [lang, setLang] = useState<AcademyLanguage>('en');
  const [category, setCategory] = useState<'All' | AcademyCategory>('All');
  const [lessons, setLessons] = useState<AcademyLesson[]>(initialLessons || []);
  const [progressList, setProgressList] = useState<BitcoinAcademyProgress[]>(
    initialProgress || []
  );
  const [selectedLessonId, setSelectedLessonId] = useState<string>('');
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [quizFeedback, setQuizFeedback] = useState<{
    score: number;
    passed: boolean;
    message: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [offlineNotice, setOfflineNotice] = useState(false);

  // Interactive practical tool states
  const [demoNgn, setDemoNgn] = useState('15000');
  const [demoAddress, setDemoAddress] = useState('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx');
  const [demoPaymentAmtNgn, setDemoPaymentAmtNgn] = useState(5000);
  const [scamGuess, setScamGuess] = useState<'safe' | 'scam' | null>(null);

  useEffect(() => {
    let active = true;
    const loadLessons = async () => {
      try {
        const res = await apiFetch('/api/academy/lessons');
        if (res.ok) {
          const data = (await res.json()) as { lessons: AcademyLesson[] };
          if (!active) return;
          setLessons(data.lessons || []);
          try {
            localStorage.setItem(ACADEMY_CACHE_KEY, JSON.stringify(data.lessons || []));
          } catch {
            // ignore quota errors
          }
          setOfflineNotice(false);
          if (!selectedLessonId && data.lessons?.[0]) {
            setSelectedLessonId(data.lessons[0].id);
          }
          return;
        }
      } catch {
        // Fallback to cached lessons for low-bandwidth / offline access
      }

      try {
        const cached = localStorage.getItem(ACADEMY_CACHE_KEY);
        if (cached && active) {
          const parsed = JSON.parse(cached) as AcademyLesson[];
          setLessons(parsed);
          setOfflineNotice(true);
          if (!selectedLessonId && parsed[0]) setSelectedLessonId(parsed[0].id);
        }
      } catch {
        // ignore
      }
    };
    void loadLessons();

    if (!userId) {
      try {
        const localProg = localStorage.getItem(ACADEMY_LOCAL_PROGRESS_KEY);
        if (localProg) setProgressList(JSON.parse(localProg) as BitcoinAcademyProgress[]);
      } catch {
        // ignore
      }
    }
    return () => {
      active = false;
    };
  }, [userId, selectedLessonId]);

  useEffect(() => {
    if (initialProgress) setProgressList(initialProgress);
  }, [initialProgress]);

  const filteredLessons = useMemo(
    () =>
      lessons
        .filter((l) => category === 'All' || l.category === category)
        .sort((a, b) => a.order - b.order),
    [lessons, category]
  );

  const activeLesson = useMemo(
    () =>
      filteredLessons.find((l) => l.id === selectedLessonId) ||
      filteredLessons[0] ||
      lessons[0] ||
      null,
    [filteredLessons, lessons, selectedLessonId]
  );

  const completedIds = useMemo(
    () => new Set(progressList.filter((p) => p.completionStatus === 'Completed').map((p) => p.lessonId)),
    [progressList]
  );

  const progressPct =
    lessons.length > 0 ? Math.round((completedIds.size / lessons.length) * 100) : 0;

  const handleSelectLesson = (id: string) => {
    setSelectedLessonId(id);
    setAnswers({});
    setQuizFeedback(null);
    setScamGuess(null);
  };

  const handleSubmitQuiz = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLesson) return;
    setSubmitting(true);

    try {
      if (userId) {
        const res = await apiJson<{
          progressRecord: BitcoinAcademyProgress;
          evaluation: { score: number; passed: boolean; correctCount: number; totalCount: number };
        }>('/api/academy/progress', {
          method: 'POST',
          body: JSON.stringify({
            lessonId: activeLesson.id,
            answers,
          }),
        });
        setProgressList((prev) => [
          res.progressRecord,
          ...prev.filter((p) => p.lessonId !== activeLesson.id),
        ]);
        setQuizFeedback({
          score: res.evaluation.score,
          passed: res.evaluation.passed,
          message: res.evaluation.passed
            ? lang === 'ha'
              ? `Madalla! Kun ci ${res.evaluation.score}% kuma an adana nasararku.`
              : `Passed (${res.evaluation.score}%) — lesson marked Completed and saved to your profile.`
            : lang === 'ha'
              ? `Kashi ${res.evaluation.score}% kuka samu. Ku sake karantawa ku gwada (ana buƙatar 70%).`
              : `Scored ${res.evaluation.score}%. Review the lesson steps and try again (70% needed).`,
        });
        await onProgressUpdated?.();
      } else {
        // Guest learning without login or wallet: client evaluation + localStorage persistence
        const total = activeLesson.quiz.length;
        const correct = activeLesson.quiz.filter((q) => answers[q.id] === q.correctOptionIndex).length;
        const score = total > 0 ? Math.round((correct / total) * 100) : 100;
        const passed = score >= 70;
        const localRec: BitcoinAcademyProgress = {
          id: `guest_${activeLesson.id}`,
          userId: 'guest',
          lessonId: activeLesson.id,
          progress: passed ? 100 : 50,
          completionStatus: passed ? 'Completed' : 'In Progress',
          quizScore: score,
          attempts: 1,
          completedAt: passed ? new Date().toISOString() : undefined,
          updatedAt: new Date().toISOString(),
        };
        const nextList = [localRec, ...progressList.filter((p) => p.lessonId !== activeLesson.id)];
        setProgressList(nextList);
        try {
          localStorage.setItem(ACADEMY_LOCAL_PROGRESS_KEY, JSON.stringify(nextList));
        } catch {
          // ignore
        }
        setQuizFeedback({
          score,
          passed,
          message: passed
            ? lang === 'ha'
              ? `Madalla (${score}%). An adana a na'urarku — ba tare da wallet ba.`
              : `Passed (${score}%)! Saved locally on this device — zero wallet required.`
            : `Scored ${score}%. Try again (70% needed to complete lesson).`,
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Banner Header */}
      <div className="overflow-hidden rounded-xl border border-[#E2EAE0] bg-white">
        <div className="grid items-center gap-4 md:grid-cols-5">
          <div className="p-5 md:col-span-3">
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#159B42]">
                <BookOpen className="h-4 w-4" /> FarmFund Bitcoin Academy
              </span>
              {offlineNotice && (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700">
                  <WifiOff className="h-3.5 w-3.5" /> Offline Cache Active
                </span>
              )}
            </div>
            <h2 className="mt-1 text-xl font-bold text-[#142218]">
              {lang === 'ha'
                ? 'Koyon Bitcoin da Lightning don Manoma da Ma’aikata'
                : 'Practical Bitcoin Literacy for Farmers, Workers & Merchants'}
            </h2>
            <p className="mt-1 text-xs text-[#4A5D4E]">
              {lang === 'ha'
                ? 'Babu buƙatar wallet ko kuɗi kafin koyo. Darussa 14 masu sauƙi a Turanci da Hausa.'
                : 'Learn completely free before connecting any wallet. 14 concise, mobile-first lessons in English and Hausa covering sats, wallets, Lightning, safety, and produce commerce.'}
            </p>

            {/* Controls: Language Toggle + Progress */}
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <div className="inline-flex rounded-lg border border-[#D4E2D1] bg-[#F5F8F3] p-0.5">
                <button
                  type="button"
                  onClick={() => setLang('en')}
                  className={`inline-flex items-center gap-1 rounded-md px-3 py-1 text-xs font-bold ${
                    lang === 'en' ? 'bg-[#159B42] text-white' : 'text-[#314436]'
                  }`}
                >
                  <Globe className="h-3.5 w-3.5" /> English
                </button>
                <button
                  type="button"
                  onClick={() => setLang('ha')}
                  className={`inline-flex items-center gap-1 rounded-md px-3 py-1 text-xs font-bold ${
                    lang === 'ha' ? 'bg-[#159B42] text-white' : 'text-[#314436]'
                  }`}
                >
                  Hausa
                </button>
              </div>

              <div className="flex items-center gap-2 text-xs font-semibold text-[#116B32]">
                <Award className="h-4 w-4" />
                <span className="tabular-nums">
                  {completedIds.size} / {lessons.length} {lang === 'ha' ? 'An Kammala' : 'Completed'} ({progressPct}%)
                </span>
              </div>

              {!userId && onRequestSignUp && (
                <button
                  type="button"
                  onClick={onRequestSignUp}
                  className="rounded-lg border border-[#159B42] px-3 py-1 text-xs font-semibold text-[#116B32] hover:bg-[#F2FBF5]"
                >
                  Save Certificates Across Devices
                </button>
              )}
            </div>

            <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-[#E2EAE0]">
              <div
                className="h-full bg-[#159B42] transition-all"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>

          <div className="h-44 md:col-span-2 md:h-full">
            <img
              src={academyHeroImg}
              alt="Farmers learning Bitcoin mobile payments at agricultural cooperative"
              className="h-full w-full object-cover"
            />
          </div>
        </div>
      </div>

      {/* Category Filter */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCategory(c)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                category === c
                  ? 'bg-[#159B42] text-white'
                  : 'border border-[#E2EAE0] bg-white text-[#314436] hover:bg-[#F5F8F3]'
              }`}
            >
              {c}
            </button>
          ))}
        </div>
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#5C7060]">
          <HardDriveDownload className="h-3.5 w-3.5" /> Cached locally for offline reading
        </span>
      </div>

      {/* Curriculum Sidebar + Lesson Reader */}
      <div className="grid gap-5 lg:grid-cols-12">
        <div className="space-y-1.5 rounded-xl border border-[#E2EAE0] bg-white p-3 lg:col-span-4">
          <div className="px-2 py-1 text-[11px] font-bold uppercase tracking-wider text-[#5C7060]">
            Curriculum ({filteredLessons.length})
          </div>
          {filteredLessons.map((l) => {
            const isSelected = activeLesson?.id === l.id;
            const done = completedIds.has(l.id);
            return (
              <button
                key={l.id}
                type="button"
                onClick={() => handleSelectLesson(l.id)}
                className={`flex w-full items-start justify-between gap-2 rounded-lg border px-3 py-2.5 text-left text-xs transition-colors ${
                  isSelected
                    ? 'border-[#159B42] bg-[#F2FBF5] font-bold text-[#116B32]'
                    : 'border-transparent bg-white text-[#142218] hover:bg-[#F5F8F3]'
                }`}
              >
                <div>
                  <div>{lang === 'ha' ? l.titleHa : l.titleEn}</div>
                  <div className="mt-0.5 text-[11px] font-normal text-[#5C7060]">
                    {l.category} · {l.estimatedMinutes} min
                  </div>
                </div>
                {done && <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#159B42]" />}
              </button>
            );
          })}
        </div>

        <div className="space-y-4 lg:col-span-8">
          {activeLesson && (
            <div className="rounded-xl border border-[#E2EAE0] bg-white p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2EAE0] pb-3">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#159B42]">
                    {activeLesson.category} · {activeLesson.estimatedMinutes} min
                  </span>
                  <h3 className="mt-0.5 text-lg font-bold text-[#142218]">
                    {lang === 'ha' ? activeLesson.titleHa : activeLesson.titleEn}
                  </h3>
                </div>
                {completedIds.has(activeLesson.id) && (
                  <span className="inline-flex items-center gap-1 rounded border border-[#BBE5C8] bg-[#F2FBF5] px-2.5 py-1 text-xs font-bold text-[#116B32]">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {lang === 'ha' ? 'An Kammala' : 'Completed'}
                  </span>
                )}
              </div>

              <p className="mt-3 text-sm font-medium text-[#314436]">
                {lang === 'ha' ? activeLesson.summaryHa : activeLesson.summaryEn}
              </p>

              <div className="mt-4 space-y-2.5 text-sm leading-relaxed text-[#142218]">
                {(lang === 'ha' ? activeLesson.contentHa : activeLesson.contentEn).map((para, i) => (
                  <p key={i}>{para}</p>
                ))}
              </div>

              <div className="mt-4 rounded-xl border border-[#D4E2D1] bg-[#F5F8F3] p-4">
                <div className="text-xs font-bold uppercase tracking-wider text-[#116B32]">
                  {lang === 'ha' ? 'Matakai Masu Amfani' : 'Practical Action Steps'}
                </div>
                <ol className="mt-2 list-decimal space-y-1.5 pl-4 text-xs text-[#314436]">
                  {(lang === 'ha' ? activeLesson.stepsHa : activeLesson.stepsEn).map((step, idx) => (
                    <li key={idx}>{step}</li>
                  ))}
                </ol>
              </div>

              {/* Interactive Practical Simulator */}
              {activeLesson.practicalDemoType !== 'none' && (
                <div className="mt-4 rounded-xl border border-[#159B42]/40 bg-[#F2FBF5] p-4">
                  <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#116B32]">
                    <Sparkles className="h-4 w-4" /> Interactive Practice Exercise ({activeLesson.practicalDemoType})
                  </div>

                  {(activeLesson.practicalDemoType === 'sats-converter' ||
                    activeLesson.practicalDemoType === 'ngn-quote-timer') && (
                    <div className="mt-2 grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="block text-xs font-semibold text-[#314436]">
                          Enter Naira (₦) Amount
                        </label>
                        <input
                          type="number"
                          value={demoNgn}
                          onChange={(e) => setDemoNgn(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-[#CBD8C9] bg-white px-3 py-1.5 text-xs tabular-nums"
                        />
                      </div>
                      <div className="rounded-lg bg-white p-2.5 text-xs tabular-nums">
                        <div className="font-bold text-[#116B32]">
                          {Math.round(
                            ((Number(demoNgn) || 0) * 100_000_000) / DEFAULT_NGN_PER_BTC_FALLBACK
                          ).toLocaleString('en-US')}{' '}
                          sats
                        </div>
                        <div className="text-[11px] text-[#5C7060]">
                          ={' '}
                          {satsToBtcString(
                            Math.round(
                              ((Number(demoNgn) || 0) * 100_000_000) / DEFAULT_NGN_PER_BTC_FALLBACK
                            )
                          )}{' '}
                          BTC @ ₦{DEFAULT_NGN_PER_BTC_FALLBACK.toLocaleString('en-NG')}/BTC
                        </div>
                      </div>
                    </div>
                  )}

                  {activeLesson.practicalDemoType === 'address-checker' && (
                    <div className="mt-2 space-y-2">
                      <input
                        type="text"
                        value={demoAddress}
                        onChange={(e) => setDemoAddress(e.target.value)}
                        placeholder="Paste any Bitcoin address (bc1/tb1) or BOLT11 invoice to test checksum"
                        className="w-full rounded-lg border border-[#CBD8C9] bg-white px-3 py-1.5 font-mono text-xs"
                      />
                      <div className="text-xs font-semibold text-[#116B32]">
                        {isValidBitcoinAddress(demoAddress)
                          ? 'Valid Bech32/Base58 Bitcoin Address Format Detected'
                          : isValidBolt11Invoice(demoAddress)
                            ? 'Valid Lightning BOLT11 Invoice Detected'
                            : 'Not a valid Bitcoin address or Lightning invoice — check spelling.'}
                      </div>
                    </div>
                  )}

                  {(activeLesson.practicalDemoType === 'lightning-vs-onchain' ||
                    activeLesson.practicalDemoType === 'fee-estimator') && (
                    <div className="mt-2 space-y-2 text-xs">
                      <label className="block font-semibold text-[#314436]">
                        Test Payment Amount: ₦{demoPaymentAmtNgn.toLocaleString('en-NG')}
                      </label>
                      <input
                        type="range"
                        min={500}
                        max={250000}
                        step={500}
                        value={demoPaymentAmtNgn}
                        onChange={(e) => setDemoPaymentAmtNgn(Number(e.target.value))}
                        className="w-full accent-[#159B42]"
                      />
                      <div className="rounded-lg bg-white p-2.5 font-semibold text-[#142218]">
                        <Zap className="mr-1 inline h-3.5 w-3.5 text-[#159B42]" />
                        Recommended Rail:{' '}
                        {demoPaymentAmtNgn < 50000
                          ? 'Lightning Network (Instant, tiny ~1–5 sat fee for wages & groceries)'
                          : 'On-Chain Bitcoin (Verifiable Mempool txid & clear settlement proof for bulk harvest/sponsorship)'}
                      </div>
                    </div>
                  )}

                  {activeLesson.practicalDemoType === 'scam-detector' && (
                    <div className="mt-2 space-y-2 text-xs">
                      <p className="font-semibold text-[#142218]">
                        Scenario: Someone claims to be &quot;FarmFund Support&quot; and asks for your 12-word recovery phrase to &quot;unlock pending harvest payout.&quot; What is this?
                      </p>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setScamGuess('safe')}
                          className="rounded-lg border border-[#CBD8C9] bg-white px-3 py-1 font-semibold"
                        >
                          Legitimate Request
                        </button>
                        <button
                          type="button"
                          onClick={() => setScamGuess('scam')}
                          className="rounded-lg bg-[#142218] px-3 py-1 font-semibold text-white"
                        >
                          Scam — Never Share!
                        </button>
                      </div>
                      {scamGuess === 'scam' && (
                        <div className="font-bold text-[#116B32]">
                          Correct! FarmFund and real wallets NEVER ask for your recovery words.
                        </div>
                      )}
                      {scamGuess === 'safe' && (
                        <div className="flex items-center gap-1 font-bold text-red-700">
                          <ShieldAlert className="h-4 w-4" /> Warning: Sharing 12 recovery words steals all wallet funds immediately!
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Quiz Section */}
              {activeLesson.quiz.length > 0 && (
                <form onSubmit={(e) => void handleSubmitQuiz(e)} className="mt-5 border-t border-[#E2EAE0] pt-4">
                  <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#142218]">
                    <HelpCircle className="h-4 w-4 text-[#159B42]" />
                    {lang === 'ha' ? 'Gwajin Fahimta' : 'Lesson Comprehension Check'}
                  </div>

                  <div className="mt-3 space-y-4">
                    {activeLesson.quiz.map((q) => {
                      const opts = lang === 'ha' ? q.optionsHa : q.optionsEn;
                      return (
                        <div key={q.id} className="rounded-lg border border-[#E2EAE0] bg-[#F5F8F3] p-3">
                          <div className="text-xs font-bold text-[#142218]">
                            {lang === 'ha' ? q.questionHa : q.questionEn}
                          </div>
                          <div className="mt-2 space-y-1.5">
                            {opts.map((opt, oIdx) => (
                              <label
                                key={oIdx}
                                className="flex cursor-pointer items-center gap-2 rounded border border-transparent bg-white px-3 py-2 text-xs hover:border-[#159B42]/40"
                              >
                                <input
                                  type="radio"
                                  name={q.id}
                                  checked={answers[q.id] === oIdx}
                                  onChange={() => setAnswers((prev) => ({ ...prev, [q.id]: oIdx }))}
                                  className="accent-[#159B42]"
                                />
                                <span>{opt}</span>
                              </label>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {quizFeedback && (
                    <div
                      className={`mt-3 rounded-lg border px-3 py-2 text-xs font-bold ${
                        quizFeedback.passed
                          ? 'border-[#BBE5C8] bg-[#F2FBF5] text-[#116B32]'
                          : 'border-amber-200 bg-amber-50 text-amber-800'
                      }`}
                    >
                      {quizFeedback.message}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="mt-4 rounded-lg bg-[#159B42] px-5 py-2.5 text-xs font-bold text-white hover:bg-[#116B32] disabled:opacity-60"
                  >
                    {submitting
                      ? 'Grading...'
                      : lang === 'ha'
                        ? 'Aika Amsoshi & Kammala Darasi'
                        : 'Check Answers & Complete Lesson'}
                  </button>
                </form>
              )}
            </div>
          )}

          {/* Certificate & Skill Badge Card when >= 1 lesson done */}
          {completedIds.size > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#BBE5C8] bg-[#F2FBF5] p-4">
              <div className="flex items-center gap-3">
                <Award className="h-8 w-8 text-[#159B42]" />
                <div>
                  <div className="text-sm font-bold text-[#142218]">
                    FarmFund Bitcoin Literacy Record — {userName || 'Community Learner'}
                  </div>
                  <div className="text-xs text-[#314436]">
                    {completedIds.size} of {lessons.length} lessons completed ({progressPct}% progress)
                  </div>
                </div>
              </div>
              {progressPct === 100 && (
                <span className="rounded border border-[#159B42] bg-white px-3 py-1 text-xs font-bold text-[#116B32]">
                  Certified Bitcoin Farmer &amp; Merchant Graduate
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
