import React from 'react';
import { Users } from 'lucide-react';
import type { GroupConversation, GroupMessage } from '../../services/api';
import { messagePreview } from '../../../server/messagePreview';

/** Small group pieces used by the chat list (the full group screen loads only when a group is opened). */

/** Group photo, or the grey group icon when there is none (never a made-up picture). */
export const GroupAvatar: React.FC<{ photo?: string; name: string; size: number }> = ({ photo, name, size }) => (
  photo
    ? <img src={photo} alt={name} className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />
    : <span role="img" aria-label={name} className="grid shrink-0 place-items-center rounded-full bg-[#E4E6EB] text-[#8A8D91]" style={{ width: size, height: size }}><Users size={Math.round(size * 0.5)} strokeWidth={2.25} /></span>
);

export const firstName = (name: string) => (name || '').trim().split(/\s+/)[0] || 'Someone';
export const listNames = (names: string[]) => names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "You added Ama", "Musa left", "Ama changed the group name to "Family"" — from the notice, in my words. */
export function groupNoticeText(m: GroupMessage, myId?: string): string {
  const s = m.system;
  if (!s) return m.text;
  const actor = s.actorId === myId ? 'You' : s.actorName;
  const targets = listNames((s.targetIds || []).map((id, index) => (id === myId ? 'you' : s.targetNames[index] || 'someone')));
  switch (s.kind) {
    case 'created': return `${actor} created group "${s.detail || ''}"`;
    case 'added': return `${actor} added ${targets}`;
    case 'removed': return `${actor} removed ${targets}`;
    case 'left': return `${actor} left`;
    case 'renamed': return `${actor} changed the group name to "${s.detail || ''}"`;
    case 'description': return `${actor} changed the group description`;
    case 'photo': return s.detail === 'removed' ? `${actor} removed the group photo` : `${actor} changed the group photo`;
    case 'admin':
      if (s.detail === 'on' && s.targetIds?.[0] === s.actorId) return capital(`${targets} ${targets === 'you' ? 'are' : 'is'} now an admin`);
      return s.detail === 'off' ? `${actor} dismissed ${targets} as admin` : `${actor} made ${targets} an admin`;
    case 'settings': {
      const [key, on] = String(s.detail || '').split(':');
      const who = on === 'on' ? 'only admins' : 'all members';
      return key === 'onlyAdminsEdit' ? `${actor} changed this group so ${who} can edit the group info` : `${actor} changed this group so ${who} can send messages`;
    }
    default: return m.text;
  }
}

/** One line for the chat list: "You: hi", "Ama: 📷 Photo" or a notice. */
export function groupPreview(row: GroupConversation, myId?: string): string {
  const m = row.lastMessage;
  if (!m) return 'Group created';
  if (m.system) return groupNoticeText(m, myId);
  return `${m.senderId === myId ? 'You' : firstName(m.senderName)}: ${messagePreview(m)}`;
}

