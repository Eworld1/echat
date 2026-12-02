import React, { useEffect, useState } from 'react';
import { UserAvatar } from './UserAvatar';
import { Cake, MessageCircle } from 'lucide-react';
import { api } from '../services/api';
import type { User } from '../types';

interface BirthdayEntry { user: User; daysUntil: number; turns?: number; }

interface BirthdayCardProps {
  onViewProfile: (userId: string) => void;
  onSendMessage: (user: User) => void;
}

export const BirthdayCard: React.FC<BirthdayCardProps> = ({ onViewProfile, onSendMessage }) => {
  const [birthdays, setBirthdays] = useState<BirthdayEntry[]>([]);

  useEffect(() => {
    let active = true;
    api.getBirthdays().then(data => { if (active) setBirthdays(data); }).catch(() => { if (active) setBirthdays([]); });
    return () => { active = false; };
  }, []);

  // Facebook right column: the Birthdays title stays, with a simple line when nobody has one today.
  return <section className="px-2 pb-3 pt-1" aria-label="Birthdays">
    <h3 className="mb-2 flex items-center gap-2 text-[17px] font-semibold text-[#65676B] dark:text-slate-300">Birthdays</h3>
    {!birthdays.length && <p className="flex items-center gap-3 text-[15px] text-[#1A1A1A] dark:text-slate-200"><Cake size={26} className="shrink-0 text-[#0B5C3F]" />No birthdays today</p>}
    <div className="space-y-3">
      {birthdays.map(({ user, daysUntil, turns }) => <div key={user.id} className="flex items-center gap-2">
        <button type="button" onClick={() => onViewProfile(user.id)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <UserAvatar src={user.avatar} name={user.name} size={36} />
          <span className="min-w-0"><span className="block truncate text-sm font-semibold text-[#1A1A1A] dark:text-slate-100">{daysUntil === 0 ? `Today is ${user.name}’s birthday` : user.name}</span><span className="block text-xs text-[#65676B]">{daysUntil === 0 ? 'Wish them a happy birthday!' : `${turns !== undefined ? `Turns ${turns}` : 'Birthday'} in ${daysUntil} ${daysUntil === 1 ? 'day' : 'days'}`}</span></span>
        </button>
        <button type="button" title="Send birthday message" aria-label={`Send birthday message to ${user.name}`} onClick={() => onSendMessage(user)} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#E4E6EB] text-[#0B5C3F] hover:bg-[#D8DADF] dark:bg-white/10 dark:text-[#6fcf9f]"><MessageCircle size={17} /></button>
      </div>)}
    </div>
  </section>;
};
