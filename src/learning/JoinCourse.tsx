import React, { useState } from 'react';
import { KeyRound, Loader2 } from 'lucide-react';
import { friendlyError } from '../services/friendlyError';
import { learningApi } from './learningApi';
import { goLearning } from './nav';
import { PageHeader, card, field, primaryButton } from './ui';

/** /learning/join[?code=…]: join a course with the invite code the teacher shared. */
export const JoinCourse: React.FC<{ initialCode?: string }> = ({ initialCode = '' }) => {
  const [code, setCode] = useState(initialCode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true); setError('');
    try { const { course } = await learningApi.join(code); goLearning(`/learning/courses/${course.id}`); }
    catch (err) { setError(friendlyError(err, 'Could not join with that code. Please try again.')); }
    finally { setBusy(false); }
  };
  return (
    <main className="ec-human mx-auto w-full max-w-md px-3 pb-24 pt-3 sm:px-4" data-testid="learning-join">
      <PageHeader title="Join a course" />
      <form onSubmit={submit} className={`${card} space-y-3 p-4 sm:p-5`}>
        <p className="flex items-center gap-2 text-[15px] text-[#1A1A1A]"><KeyRound size={18} />Enter the invite code from your teacher.</p>
        <input value={code} onChange={event => setCode(event.target.value.toUpperCase().slice(0, 12))} placeholder="ABCD-2345" aria-label="Invite code" autoCapitalize="characters" autoComplete="off" className={`${field} text-center text-[18px] font-bold tracking-[0.2em]`} />
        {error && <p role="alert" className="text-[14px] font-semibold text-[#C62828]">{error}</p>}
        <button type="submit" disabled={busy || code.replace(/[^A-Za-z0-9]/g, '').length < 8} className={`${primaryButton} w-full`}>{busy && <Loader2 size={15} className="animate-spin" />}Join course</button>
      </form>
    </main>
  );
};

export default JoinCourse;
