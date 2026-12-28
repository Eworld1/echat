import { usePreferences } from '../context/PreferencesContext';
import { withRetry } from '../services/retry';
import { UserAvatar } from './UserAvatar';
import React, { useState, useEffect } from 'react';
import { User } from '../types';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { UserCheck, UserPlus, MessageCircle, X, Search, Users } from 'lucide-react';
import { VerifiedBadge } from './VerifiedBadge';
import { echatConfirm, echatAlert } from './EchatDialog';
import { friendlyError } from '../services/friendlyError';

interface FriendsViewProps {
  onOpenChat: (user: User) => void;
  onViewProfile: (userId: string) => void;
}

export const FriendsView: React.FC<FriendsViewProps> = ({
  onOpenChat,
  onViewProfile
}) => {
  const { user, refreshUser } = useAuth();
  const { t } = usePreferences();
  const [allUsers, setAllUsers] = useState<User[]>([]);
  const [search, setSearch] = useState('');
  const [activeTab, setActiveTab] = useState<'requests' | 'friends' | 'suggestions'>('requests');
  const [isLoading, setIsLoading] = useState(true);
  const [sentNow, setSentNow] = useState<Set<string>>(new Set());

  const loadData = async () => {
    setIsLoading(true);
    try {
      const list = await api.getUsers();
      const validList = Array.isArray(list) ? list : [];
      // Developer always at top
      const sorted = [...validList].sort((a, b) => {
        const aIsDev = a.isOfficialDeveloper || a.email?.toLowerCase().trim() === 'eldermoses89@gmail.com' ? 1 : 0;
        const bIsDev = b.isOfficialDeveloper || b.email?.toLowerCase().trim() === 'eldermoses89@gmail.com' ? 1 : 0;
        return bIsDev - aIsDev;
      });
      setAllUsers(sorted);
      await refreshUser();
    } catch (err) {
      console.error('Failed to load users:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  if (!user) return null;

  const friendsList = allUsers.filter(u => user.friends.includes(u.id));
  const requestsReceived = allUsers.filter(u => user.friendRequestsReceived.includes(u.id));
  const suggestions = allUsers.filter(
    u => u.id !== user.id && !user.friends.includes(u.id) && !user.friendRequestsReceived.includes(u.id)
  );

  // Accept / Decline: tried again quietly on a network blip (a repeat is safe: the server confirms it once).
  const handleAccept = async (fromUserId: string) => {
    try { await withRetry(() => api.acceptFriendRequest(fromUserId), { feature: 'main-friends', op: 'accept' }); }
    catch (err) { echatAlert(friendlyError(err, 'Could not accept the friend request. Please try again.')); }
    loadData();
  };

  const handleReject = async (fromUserId: string) => {
    try { await withRetry(() => api.rejectFriendRequest(fromUserId), { feature: 'main-friends', op: 'decline' }); }
    catch (err) { echatAlert(friendlyError(err, 'Could not decline the friend request. Please try again.')); }
    loadData();
  };

  const handleSendRequest = async (toUserId: string) => {
    setSentNow(prev => new Set(prev).add(toUserId)); // button flips to "Request Sent" immediately
    try {
      await withRetry(() => api.sendFriendRequest(toUserId), { feature: 'main-friends', op: 'request' });
      loadData();
    } catch (err) {
      setSentNow(prev => {
        const next = new Set(prev);
        next.delete(toUserId);
        return next;
      });
      echatAlert(friendlyError(err, 'Could not send the friend request. Please try again.'));
    }
  };

  const handleUnfriend = async (friendId: string) => {
    if (!(await echatConfirm({ title: 'Unfriend?', message: 'You will no longer be friends on Echat.', confirmLabel: 'Unfriend', danger: true }))) return;
    await api.unfriend(friendId);
    loadData();
  };

  const filteredUsers = (list: User[]) => {
    if (!search.trim()) return list;
    return list.filter(u => u.name.toLowerCase().includes(search.toLowerCase()) || u.location.toLowerCase().includes(search.toLowerCase()));
  };

  return (
    <div className="ec-human max-w-4xl mx-auto pb-12">
      {/* Top Banner */}
      <div className="bg-white rounded-lg border border-[#DADDE1] p-4 mb-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-[#1A1A1A] flex items-center gap-2">
              {t('friends')}
            </h1>
            <p className="text-[13px] text-[#65676B] mt-0.5">
              Friend requests, your friends, and people you may know.
            </p>
          </div>

          <div className="relative w-full sm:w-64">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#65676B]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('search_friends')}
              className="w-full pl-9 pr-3 py-2 bg-[#F0F2F5] text-sm rounded-full border border-transparent focus:bg-white focus:outline-hidden focus:border-[#0B5C3F] transition"
            />
          </div>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1 mt-3 border-t border-[#E4E6EB] pt-3 overflow-x-auto">
          <button
            onClick={() => setActiveTab('requests')}
            className={`shrink-0 whitespace-nowrap px-3 py-2 rounded-full text-sm font-semibold transition flex items-center gap-2 ${
              activeTab === 'requests' ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'text-[#65676B] hover:bg-[#F0F2F5]'
            }`}
          >
            Requests
            {requestsReceived.length > 0 && (
              <span className={`px-2 py-0.5 rounded-full text-[10px] ${'bg-[#E41E3F] text-white font-bold'}`}>
                {requestsReceived.length}
              </span>
            )}
          </button>

          <button
            onClick={() => setActiveTab('friends')}
            className={`shrink-0 whitespace-nowrap px-3 py-2 rounded-full text-sm font-semibold transition ${
              activeTab === 'friends' ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'text-[#65676B] hover:bg-[#F0F2F5]'
            }`}
          >
            Your friends
          </button>

          <button
            onClick={() => setActiveTab('suggestions')}
            className={`shrink-0 whitespace-nowrap px-3 py-2 rounded-full text-sm font-semibold transition ${
              activeTab === 'suggestions' ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'text-[#65676B] hover:bg-[#F0F2F5]'
            }`}
          >
            Suggestions
          </button>
        </div>
      </div>

      {/* Requests Tab */}
      {activeTab === 'requests' && (
        <div className="space-y-3">
          <h2 className="text-[17px] font-bold text-[#1A1A1A]">
            Friend requests{requestsReceived.length > 0 ? ` · ${requestsReceived.length}` : ''}
          </h2>

          {requestsReceived.length === 0 ? (
            <div className="bg-white rounded-lg border border-[#DADDE1] p-8 text-center text-[#65676B]">
              <UserCheck size={36} className="mx-auto mb-2 opacity-50" />
              <p className="text-sm font-semibold">{t('no_pending_requests')}</p>
              <p className="text-[13px] text-[#65676B] mt-1">Look at Suggestions to find people you know.</p>
            </div>
          ) : (
            <div className="grid grid-cols-2 md:grid-cols-3 gap-2 sm:gap-3">
              {filteredUsers(requestsReceived).map(u => (
                <div key={u.id} className="bg-white rounded-lg border border-[#DADDE1] overflow-hidden flex flex-col">
                  <div className="h-44 overflow-hidden relative cursor-pointer" onClick={() => onViewProfile(u.id)}>
                    <UserAvatar src={u.avatar} name={u.name} fill shape="square" imgClassName="" />
                  </div>
                  <div className="p-3 flex-1 flex flex-col justify-between">
                    <div>
                      <h4 onClick={() => onViewProfile(u.id)} className="font-semibold text-[#1A1A1A] text-[15px] hover:underline cursor-pointer">
                        {u.name}
                      </h4>
                      <p className="text-[13px] text-[#65676B] truncate mt-0.5">{u.location || u.bio}</p>
                    </div>
                    <div className="mt-3 space-y-1.5">
                      <button
                        onClick={() => handleAccept(u.id)}
                        className="w-full py-2 bg-[#0B5C3F] hover:bg-[#094A33] text-white rounded-md text-[13px] font-semibold transition"
                      >
                        {t('confirm_request')}
                      </button>
                      <button
                        onClick={() => handleReject(u.id)}
                        className="w-full py-2 bg-[#E4E6EB] hover:bg-[#D8DADF] text-[#1A1A1A] rounded-md text-[13px] font-semibold transition"
                      >
                        {t('delete_request')}
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Friends Tab */}
      {activeTab === 'friends' && (
        <div className="space-y-3">
          <h2 className="text-[17px] font-bold text-[#1A1A1A]">
            {friendsList.length} {friendsList.length === 1 ? 'friend' : 'friends'}
          </h2>

          {friendsList.length === 0 ? (
            <div className="bg-white rounded-lg border border-[#DADDE1] p-8 text-center text-[#65676B]">
              <Users size={36} className="mx-auto mb-2 opacity-50" />
              <p className="text-sm font-semibold">{t('no_friends_yet')}</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {filteredUsers(friendsList).map(u => {
                const isDev = u.isOfficialDeveloper || u.email?.toLowerCase().trim() === 'eldermoses89@gmail.com';
                const displayName = u.name;

                return (
                  <div key={u.id} className="bg-white rounded-lg border border-[#DADDE1] p-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0 cursor-pointer" onClick={() => onViewProfile(u.id)}>
                      <UserAvatar src={u.avatar} name={displayName} size={56} shape="rounded" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <h4 className="font-semibold text-[15px] text-[#1A1A1A] hover:underline truncate">
                            {displayName}
                          </h4>
                          {(u.isVerified || isDev) && <VerifiedBadge size={14} />}
                        </div>
                        <p className="text-[13px] text-[#65676B] truncate">{isDev ? 'Echat developer' : (u.location || u.work || 'Friend')}</p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      <button
                        onClick={() => onOpenChat(u)}
                        aria-label="Send message"
                        className="p-2 bg-[#E7F1EC] hover:bg-[#CFE3D8] text-[#0B5C3F] rounded-md transition"
                        title="Send message"
                      >
                        <MessageCircle size={16} />
                      </button>
                      <button
                        onClick={() => handleUnfriend(u.id)}
                        aria-label="Unfriend"
                        className="p-2 bg-[#E4E6EB] hover:bg-red-50 hover:text-red-600 text-[#1A1A1A] rounded-md transition"
                        title="Unfriend"
                      >
                        <X size={16} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Suggestions Tab */}
      {activeTab === 'suggestions' && (
        <div className="space-y-3">
          <h2 className="text-[17px] font-bold text-[#1A1A1A]">
            People you may know
          </h2>

          {filteredUsers(suggestions).length === 0 ? (
            <div className="bg-white rounded-lg border border-[#DADDE1] p-8 text-center text-[#65676B]">
              <Users size={36} className="mx-auto mb-2 opacity-50" />
              <p className="text-sm font-semibold">{t('no_suggestions')}</p>
              <p className="text-[13px] text-[#65676B] mt-1">New people who join Echat will show here.</p>
            </div>
          ) : (
            <div className="grid grid-cols-2 md:grid-cols-3 gap-2 sm:gap-3">
              {filteredUsers(suggestions).map(u => {
                const isSent = user.friendRequestsSent.includes(u.id) || sentNow.has(u.id);
                const isDev = u.isOfficialDeveloper || u.email?.toLowerCase().trim() === 'eldermoses89@gmail.com';
                const displayName = u.name;

                return (
                  <div key={u.id} className="bg-white rounded-lg border border-[#DADDE1] overflow-hidden flex flex-col">
                    <div className="h-44 overflow-hidden relative cursor-pointer" onClick={() => onViewProfile(u.id)}>
                      <UserAvatar src={u.avatar} name={displayName} fill shape="square" imgClassName="" />
                    </div>
                    <div className="p-3 flex-1 flex flex-col justify-between">
                      <div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h4 onClick={() => onViewProfile(u.id)} className="font-semibold text-[#1A1A1A] text-[15px] hover:underline cursor-pointer">
                            {displayName}
                          </h4>
                          {(u.isVerified || isDev) && <VerifiedBadge size={14} />}
                        </div>
                        <p className="text-[13px] text-[#65676B] truncate mt-0.5">{isDev ? 'Echat developer' : (u.location || u.work || 'Echat member')}</p>
                      </div>
                      <div className="mt-3">
                        {isSent ? (
                          <button
                            disabled
                            className="w-full py-2 bg-[#E4E6EB] text-[#65676B] rounded-md text-[13px] font-semibold cursor-not-allowed"
                          >
                            {t('request_sent')}
                          </button>
                        ) : (
                          <button
                            onClick={() => handleSendRequest(u.id)}
                            className="w-full py-2 bg-[#E7F1EC] hover:bg-[#CFE3D8] text-[#0B5C3F] rounded-md text-[13px] font-semibold transition flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <UserPlus size={15} />
                            {t('add_friend')}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
