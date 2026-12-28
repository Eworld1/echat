import { VerifiedBadge } from '../components/VerifiedBadge';
import { newClientId } from '../services/outbox';
import { withRetry } from '../services/retry';
import { PostPhotosButton, PostPhotosPreview, usePostPhotos } from '../components/PostPhotos';
import { APPROVAL_MESSAGES, ModerationTabs, PendingPostCard } from '../components/PostApproval';
import { InviteToGroupDialog, PlaceSettings, ReportPlaceDialog, isManager, isModerator, placeLevel } from '../components/PlaceSettings';
import { ImagePicker } from '../components/ImagePicker';
import { initialsAvatar, initialsOf } from '../utils/avatar';
import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { Group, GroupPost } from '../types';
import { PlacePostCard } from '../components/PlacePostCard';
import {
  Users2,
  Plus,
  Lock,
  Globe,
  UserCheck,
  UserPlus,
  LogOut,
  Send,
  ArrowLeft,
  Search,
  PenSquare,
  AlertCircle,
  Clock,
  EyeOff,
  Flag,
  Settings as SettingsIcon
} from 'lucide-react';
import { echatAlert } from '../components/EchatDialog';
import { friendlyError } from '../services/friendlyError';
import { startBackgroundPost } from '../services/backgroundPost';
import { DraftBanner, PendingPostCards } from '../components/PendingPosts';
/** A repeat after a lost answer finds it already gone: that counts as done. */
const goneAlready = (error: unknown) => (error as { status?: number })?.status === 404;

interface GroupsProps {
  initialGroupId?: string | null;
  onNavigateBack?: () => void;
  onOpenChat?: (user: any) => void;
}

/** Group without a cover photo: flat green tile with its initials (no generated gradient). */
const GroupCoverFallback: React.FC<{ name: string }> = ({ name }) => (
  <div className="flex h-full w-full items-center justify-center bg-[#E7F1EC] text-4xl font-bold text-[#0B5C3F]" aria-hidden="true">{initialsOf(name || 'G')}</div>
);

export const Groups: React.FC<GroupsProps> = ({ initialGroupId }) => {
  const { user, isDeveloper } = useAuth();
  const [groups, setGroups] = useState<Group[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(initialGroupId || null);
  const [activeTab, setActiveTab] = useState<'explore' | 'joined'>('explore');
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoading, setIsLoading] = useState(true);

  // Create Group Modal
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPrivacy, setNewPrivacy] = useState<'public' | 'private'>('public');
  const [newDescription, setNewDescription] = useState('');
  const [newCover, setNewCover] = useState('');
  const [newAvatar, setNewAvatar] = useState('');
  const [isCreating, setIsCreating] = useState(false);

  // Owner: change group photos
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [joinNotice, setJoinNotice] = useState('');

  // Post approval: admin's Posts / Pending Posts tabs, member's "waiting" note
  const [feedTab, setFeedTab] = useState<'posts' | 'pending'>('posts');
  const [moderatingId, setModeratingId] = useState('');
  const [postNotice, setPostNotice] = useState('');

  // Group Post creation
  const [groupPostContent, setGroupPostContent] = useState('');
  const postPhotos = usePostPhotos();

  // Shared links (?post=<id>): scroll to that post once it is on screen.
  useEffect(() => {
    const postId = new URLSearchParams(window.location.search).get('post');
    if (!postId || !selectedGroupId) return;
    const timer = window.setTimeout(() => document.getElementById(`post-${postId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 300);
    return () => window.clearTimeout(timer);
  }, [selectedGroupId, groups.length]);

  useEffect(() => {
    loadGroups();
  }, []);

  useEffect(() => {
    if (initialGroupId) {
      setSelectedGroupId(initialGroupId);
    }
  }, [initialGroupId]);

  const loadGroups = async () => {
    setIsLoading(true);
    try {
      const data = await api.getGroups();
      setGroups(Array.isArray(data) ? data : []);
    } catch (e) {
      console.error('Failed to load groups', e);
    } finally {
      setIsLoading(false);
    }
  };


  /** One id for the group being made: sending it again (a lost answer, a double tap) never makes a second one. */
  const createIdRef = useRef(newClientId());
  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setIsCreating(true);
    try {
      const details = {
        name: newName.trim(),
        privacy: newPrivacy,
        description: newDescription.trim(),
        cover: newCover.trim(),
        avatar: newAvatar.trim()
      };
      const clientId = createIdRef.current;
      // Tried again quietly on a blip: the same id comes back as the one already made, never a second group.
      const created = await withRetry(() => api.createGroup({ ...details, clientId }), { feature: 'main-groups', op: 'create' });
      createIdRef.current = newClientId();
      setGroups(prev => [created, ...prev]);
      setIsCreateModalOpen(false);
      setNewName('');
      setNewDescription('');
      setNewCover('');
      setNewAvatar('');
      setSelectedGroupId(created.id);
    } catch (e: any) {
      echatAlert(friendlyError(e, 'Could not create the group. Please try again.'));
    } finally {
      setIsCreating(false);
    }
  };

  const handleJoinGroup = async (groupId: string) => {
    try {
      const updated = await api.joinGroup(groupId) as Group & { requested?: boolean };
      setGroups(prev => prev.map(g => g.id === groupId ? updated : g));
      setJoinNotice(updated.requested ? 'Request sent. An admin will let you in.' : '');
    } catch (e: any) {
      console.error(e);
    }
  };

  const handleLeaveGroup = async (groupId: string) => {
    try {
      const updated = await api.leaveGroup(groupId);
      setGroups(prev => prev.map(g => g.id === groupId ? updated : g));
    } catch (e: any) {
      console.error(e);
    }
  };

  /**
   * Facebook style: Post clears the box at once and the post shows above the group feed as "Posting… N%"
   * (real upload progress, Keep E-Chat open, X to cancel) while photos upload in the background. It joins
   * the feed only after the server saved it; a failure shows "Posting failed - Tap to Retry".
   */
  const handleCreateGroupPost = (groupId: string) => {
    const content = groupPostContent.trim();
    const files = postPhotos.photos.map(photo => photo.file);
    if (!content && files.length === 0) return;
    setPostNotice('');
    startBackgroundPost({
      userId: user?.id || '', scope: `group:${groupId}`, text: content, files, route: { kind: 'group', targetId: groupId },
      onPosted: (newPost: GroupPost) => {
        setGroups(prev => prev.map(g => g.id === groupId ? { ...g, posts: [newPost, ...(g.posts || []).filter(p => p.id !== newPost.id)] } : g));
        setPostNotice(newPost.status === 'pending' ? APPROVAL_MESSAGES.waiting : '');
      }
    });
    setGroupPostContent('');
    postPhotos.clear();
  };


  const handleDeclinePost = async (groupId: string, postId: string) => {
    setModeratingId(postId);
    try {
      // Tried again quietly on a blip; "not found" on a repeat means the first try already removed it.
      await withRetry(() => api.declineGroupPost(groupId, postId), { feature: 'main-groups', op: 'decline' }).catch(error => { if (!goneAlready(error)) throw error; });
      setGroups(prev => prev.map(g => g.id === groupId ? { ...g, posts: (g.posts || []).filter(p => p.id !== postId) } : g));
    } catch (e: any) {
      echatAlert(friendlyError(e, 'Could not decline this post'));
    } finally {
      setModeratingId('');
    }
  };

  const handleApprovePost = async (groupId: string, postId: string) => {
    setModeratingId(postId);
    try {
      await withRetry(() => api.approveGroupPost(groupId, postId), { feature: 'main-groups', op: 'approve' });
      setGroups(prev => prev.map(g => {
        if (g.id === groupId) {
          return {
            ...g,
            posts: (g.posts || []).map(p => p.id === postId ? { ...p, status: 'approved' } : p)
          };
        }
        return g;
      }));
    } catch (e: any) {
      echatAlert(friendlyError(e, 'Failed to approve post'));
    } finally {
      setModeratingId('');
    }
  };

  const activeGroup = groups.find(g => g.id === selectedGroupId);

  const filteredGroups = groups.filter(g => {
    const matchesSearch = g.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      g.description?.toLowerCase().includes(searchQuery.toLowerCase());
    const isMember = user ? (g.members && g.members.includes(user.id)) : false;
    const matchesTab = activeTab === 'explore' || isMember;
    return matchesSearch && matchesTab;
  });

  // GROUP DETAIL VIEW
  if (activeGroup) {
    const level = placeLevel(activeGroup, user?.id, isDeveloper);
    const canManage = isManager(level);
    const canModerate = isModerator(level);
    // isOwner = the team that approves and deletes (owner, admins, moderators).
    const isOwner = canModerate;
    const isMember = user ? (activeGroup.members && activeGroup.members.includes(user.id)) : false;
    const extra = activeGroup as Group & { requested?: boolean; invitedMe?: boolean };
    const inviteOnly = activeGroup.privacy === 'hidden' || activeGroup.whoCanJoin === 'invite';
    const needsApproval = activeGroup.privacy === 'private' || activeGroup.whoCanJoin === 'approval';
    const canInvite = canModerate || (activeGroup.whoCanInvite || 'members') === 'members';
    const canPostHere = isMember && ((activeGroup.whoCanPost || 'members') === 'members' || canModerate);
    const joinBtn = 'inline-flex h-10 items-center gap-1.5 rounded-md px-4 text-sm font-semibold';
    const joinButton = isMember
      ? <button type="button" onClick={() => void handleLeaveGroup(activeGroup.id)} className={`${joinBtn} bg-[#E4E6EB] text-[#1A1A1A] hover:bg-[#D8DADF]`}><LogOut size={16} />Leave group</button>
      : extra.requested
        ? <button type="button" onClick={() => void handleLeaveGroup(activeGroup.id)} className={`${joinBtn} bg-[#E4E6EB] text-[#1A1A1A] hover:bg-[#D8DADF]`} title="Cancel request"><Clock size={16} />Requested</button>
        : inviteOnly && !extra.invitedMe && !canModerate
          ? <span className={`${joinBtn} bg-[#F0F2F5] text-[#65676B]`}><Lock size={16} />Invite only</span>
          : <button type="button" onClick={() => void handleJoinGroup(activeGroup.id)} className={`${joinBtn} bg-[#0B5C3F] text-white hover:bg-[#094A33]`}><UserPlus size={16} />{needsApproval && !extra.invitedMe && !canModerate ? 'Ask to join' : 'Join group'}</button>;
    const approvedPosts = (activeGroup.posts || []).filter(p => p.status === 'approved');
    const pendingPosts = (activeGroup.posts || []).filter(p => p.status === 'pending');
    // Feed: approved posts, plus my own posts still waiting (only I can see them; the admin sees all in Pending Posts).
    const feedPosts = (activeGroup.posts || []).filter(p => p.status === 'approved' || (!isOwner && p.status === 'pending' && p.authorId === user?.id))
      // The pinned post stays at the top.
      .sort((a, b) => Number(b.id === activeGroup.pinnedPostId) - Number(a.id === activeGroup.pinnedPostId));

    return (
      <div className="ec-human space-y-4 pb-12">
        {/* Back navigation */}
        <button
          onClick={() => setSelectedGroupId(null)}
          className="inline-flex items-center gap-2 px-3 py-1.5 bg-white rounded-md border border-[#DADDE1] text-sm font-semibold text-slate-700 hover:bg-slate-50 transition cursor-pointer"
        >
          <ArrowLeft size={16} />
          Back to all Groups
        </button>

        {/* Group header: cover, picture overlapping its bottom edge, name and info below on white */}
        <div className="overflow-hidden rounded-lg border border-[#DADDE1] bg-white">
          <div className="relative h-40 w-full bg-[#E4E6EB] sm:h-56">
            {activeGroup.cover ? <img src={activeGroup.cover} alt="" className="h-full w-full object-cover" /> : <GroupCoverFallback name={activeGroup.name} />}
            {canModerate && (
              <button type="button" onClick={() => setSettingsOpen(true)} className="absolute right-3 top-3 inline-flex h-9 items-center gap-1.5 rounded-md bg-white px-3 text-sm font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5]">
                <SettingsIcon size={16} />Settings
              </button>
            )}
          </div>
          <div className="px-4 pb-4 sm:px-6">
            <img src={activeGroup.avatar || initialsAvatar(activeGroup.name)} alt="" className="relative -mt-10 h-20 w-20 rounded-lg border-4 border-white bg-white object-cover sm:-mt-12 sm:h-24 sm:w-24" />
            <h1 className="mt-2 break-words text-2xl font-bold leading-tight text-[#1A1A1A]">
              {activeGroup.name}
              {activeGroup.isVerified && <span className="ml-1.5 inline-block align-[-3px]"><VerifiedBadge size={20} title="Verified Group" /></span>}
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-[#65676B]">
              <span className="inline-flex items-center gap-1 rounded-full bg-[#F0F2F5] px-2.5 py-0.5 text-xs font-semibold text-[#1A1A1A]">
                {activeGroup.privacy === 'public' ? <Globe size={12} /> : activeGroup.privacy === 'hidden' ? <EyeOff size={12} /> : <Lock size={12} />}
                {activeGroup.privacy === 'public' ? 'Public group' : activeGroup.privacy === 'hidden' ? 'Hidden group' : 'Private group'}
              </span>
              {activeGroup.category && <span className="rounded-full bg-[#E7F1EC] px-2.5 py-0.5 text-xs font-semibold text-[#0B5C3F]">{activeGroup.category}</span>}
              {activeGroup.hidden && canManage && <span className="rounded-full bg-[#F0F2F5] px-2.5 py-0.5 text-xs font-semibold text-[#65676B]">Hidden from Search</span>}
              <span>{activeGroup.members?.length || 0} {(activeGroup.members?.length || 0) === 1 ? 'member' : 'members'}</span>
            </div>
            {activeGroup.description && <p className="mt-3 whitespace-pre-wrap break-words text-[15px] leading-relaxed text-[#1A1A1A]">{activeGroup.description}</p>}
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {joinButton}
              {isMember && canInvite && <button type="button" onClick={() => setInviteOpen(true)} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-[#E4E6EB] px-4 text-sm font-semibold text-[#1A1A1A] hover:bg-[#D8DADF]"><UserPlus size={16} />Invite</button>}
              {user && activeGroup.ownerId !== user.id && <button type="button" onClick={() => setReportOpen(true)} aria-label={`Report ${activeGroup.name}`} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-[#E4E6EB] px-3 text-sm font-semibold text-[#1A1A1A] hover:bg-[#D8DADF]"><Flag size={16} />Report</button>}
            </div>
            {joinNotice && <p role="status" className="mt-3 rounded-md bg-[#E7F1EC] px-3 py-2 text-sm font-semibold text-[#0B5C3F]">{joinNotice}</p>}
          </div>
        </div>

        {settingsOpen && (
          <PlaceSettings kind="groups" place={activeGroup} onClose={() => setSettingsOpen(false)}
            onSaved={updated => setGroups(prev => prev.map(item => item.id === updated.id ? { ...item, ...updated, posts: item.posts } as Group : item))}
            onDeleted={() => { setSettingsOpen(false); setGroups(prev => prev.filter(item => item.id !== activeGroup.id)); setSelectedGroupId(null); }} />
        )}
        {reportOpen && <ReportPlaceDialog kind="groups" place={activeGroup} onClose={() => setReportOpen(false)} />}
        {inviteOpen && <InviteToGroupDialog group={activeGroup} onClose={() => setInviteOpen(false)} />}

        {/* Admin: Posts / Pending Posts */}
        {isOwner && <ModerationTabs active={feedTab} pendingCount={pendingPosts.length} onChange={setFeedTab} />}

        {isOwner && feedTab === 'pending' ? (
          <div className="space-y-3">
            {pendingPosts.length === 0
              ? <div className="rounded-lg border border-[#DADDE1] bg-white p-8 text-center text-sm font-semibold text-[#65676B]">No posts waiting for approval.</div>
              : pendingPosts.map(p => <PendingPostCard key={p.id} post={p} busy={moderatingId === p.id} onApprove={() => void handleApprovePost(activeGroup.id, p.id)} onDecline={() => void handleDeclinePost(activeGroup.id, p.id)} />)}
          </div>
        ) : <>
        {/* Member Post Composer */}
        {isMember && !canPostHere ? (
          <div className="rounded-lg border border-[#DADDE1] bg-white p-4 text-center text-sm font-semibold text-[#65676B]">Only group admins can post here.</div>
        ) : isMember ? (
          <div className="bg-white rounded-lg border border-[#DADDE1] p-4">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-700 mb-2">
              <PenSquare size={14} className="text-[#65676B]" />
              Write something
            </div>
            <textarea
              value={groupPostContent}
              onChange={(e) => setGroupPostContent(e.target.value)}
              placeholder="Write something to the group…"
              rows={3}
              className="w-full text-sm p-3 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30 resize-none"
            />
            <PostPhotosPreview state={postPhotos} />
            <div className="mt-2 flex flex-col sm:flex-row gap-2 items-center justify-between">
              <PostPhotosButton state={postPhotos} className="w-full justify-center sm:w-auto" />
              <button
                onClick={() => handleCreateGroupPost(activeGroup.id)}
                disabled={!groupPostContent.trim() && postPhotos.photos.length === 0}
                className="w-full sm:w-auto px-4 py-2 bg-[#0B5C3F] text-white rounded-md text-xs font-bold hover:bg-[#094A33] transition flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                <Send size={14} />
                Post to Group
              </button>
            </div>
            {postNotice && <p role="status" className="mt-2 rounded-md bg-[#E7F1EC] px-3 py-2 text-xs font-semibold text-[#0B5C3F]">{postNotice}</p>}
          </div>
        ) : (
          <div className="bg-[#F0F2F5] rounded-lg border border-[#DADDE1] p-4 text-center">
            <AlertCircle size={24} className="mx-auto text-[#0B5C3F] mb-1" />
            <p className="text-xs font-bold text-[#1A1A1A]">Join this group to post and take part</p>
            <div className="mt-2 flex justify-center">{joinButton}</div>
          </div>
        )}

        {/* "Posting… N%" cards (and a draft left by a closed app) */}
        {user && <DraftBanner scope={`group:${activeGroup.id}`} onContinue={draft => { setGroupPostContent(draft.text); postPhotos.add(draft.files); }} />}
        {user && <PendingPostCards scope={`group:${activeGroup.id}`} authorName={user.name} authorAvatar={user.avatar || initialsAvatar(user.name)} />}

        {/* Group Feed */}
        <div className="space-y-4">
          <h3 className="text-sm font-bold text-slate-800 uppercase tracking-wider px-1">
            Group Feed ({approvedPosts.length})
          </h3>

          {feedPosts.length === 0 ? (
            <div className="bg-white rounded-lg p-8 text-center border border-[#DADDE1] text-slate-500">
              <Users2 size={32} className="mx-auto text-slate-300 mb-2" />
              <p className="text-sm font-semibold">No posts yet.</p>
              
            </div>
          ) : (
            feedPosts.map(post => (
              <PlacePostCard key={post.id} kind="groups" placeId={activeGroup.id} placeName={activeGroup.name} placeAvatar={activeGroup.avatar} placeVerified={activeGroup.isVerified}
                post={post} isAdmin={isOwner} pinned={post.id === activeGroup.pinnedPostId} canPin={canManage}
                onPinChange={pin => setGroups(prev => prev.map(g => g.id === activeGroup.id ? { ...g, pinnedPostId: pin ? post.id : undefined } : g))}
                onChange={next => setGroups(prev => prev.map(g => g.id === activeGroup.id ? { ...g, posts: (g.posts || []).map(item => item.id === next.id ? next as GroupPost : item) } : g))}
                onRemoved={postId => setGroups(prev => prev.map(g => g.id === activeGroup.id ? { ...g, posts: (g.posts || []).filter(item => item.id !== postId) } : g))} />
            ))
          )}
        </div>
        </>}
      </div>
    );
  }

  // ALL GROUPS LIST VIEW
  return (
    <div className="ec-human space-y-4 pb-12">
      {/* Top Header */}
      <div className="bg-white rounded-lg p-5 border border-[#DADDE1] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[#0B5C3F] font-bold text-lg sm:text-xl">
            <Users2 size={24} />
            <h2>Groups</h2>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Join groups for your school, church, area or business.
          </p>
        </div>

        <button
          onClick={() => setIsCreateModalOpen(true)}
          className="px-4 py-2.5 bg-[#0B5C3F] text-white rounded-md text-sm font-bold hover:bg-[#094A33] transition flex items-center justify-center gap-2 cursor-pointer"
        >
          <Plus size={18} />
          Create group
        </button>
      </div>

      {/* Tabs & Search */}
      <div className="bg-white rounded-lg p-4 border border-[#DADDE1] flex flex-col sm:flex-row gap-3 items-center justify-between">
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <button
            onClick={() => setActiveTab('explore')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-bold transition cursor-pointer ${
              activeTab === 'explore'
                ? 'bg-[#0B5C3F] text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            Find groups
          </button>
          <button
            onClick={() => setActiveTab('joined')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-bold transition cursor-pointer ${
              activeTab === 'joined'
                ? 'bg-[#0B5C3F] text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            Your groups ({groups.filter(g => user && g.members?.includes(user.id)).length})
          </button>
        </div>

        <div className="relative w-full sm:w-64">
          <Search size={16} className="absolute left-3 top-2.5 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search groups..."
            className="w-full text-xs pl-9 pr-3 py-2 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30"
          />
        </div>
      </div>

      {/* Groups Grid */}
      {isLoading ? (
        <div className="p-12 text-center text-slate-400">
          <div className="w-8 h-8 rounded-full border-2 border-[#0B5C3F] border-t-transparent animate-spin mx-auto mb-2" />
          <p className="text-xs">Loading groups...</p>
        </div>
      ) : filteredGroups.length === 0 ? (
        <div className="bg-white rounded-lg p-10 text-center border border-[#DADDE1]">
          <Users2 size={40} className="mx-auto text-slate-300 mb-3" />
          <h3 className="text-base font-bold text-slate-700">No groups found</h3>
          <p className="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
            {searchQuery
              ? `No groups match "${searchQuery}".`
              : 'Create a group to start collaborating with like-minded friends!'}
          </p>
          <button
            onClick={() => setIsCreateModalOpen(true)}
            className="mt-4 px-4 py-2 bg-[#0B5C3F] text-white rounded-md text-xs font-bold hover:bg-[#094A33] cursor-pointer"
          >
            Create a Group Now
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {filteredGroups.map(group => {
            const isMember = user ? (group.members && group.members.includes(user.id)) : false;
            const requested = Boolean((group as Group & { requested?: boolean }).requested);

            return (
              <div
                key={group.id}
                className="bg-white rounded-lg border border-[#DADDE1] overflow-hidden transition flex flex-col justify-between"
              >
                <div>
                  <div
                    onClick={() => setSelectedGroupId(group.id)}
                    className="h-28 w-full bg-slate-800 relative cursor-pointer group"
                  >
                    {group.cover ? <img src={group.cover} alt={group.name} className="w-full h-full object-cover" /> : <GroupCoverFallback name={group.name} />}
                    {group.cover && <div className="absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent" />}
                    <span className="absolute top-2 right-2 text-[10px] font-bold bg-white/90 text-slate-800 px-2 py-0.5 rounded-full flex items-center gap-1">
                      {group.privacy === 'private' ? <Lock size={10} /> : <Globe size={10} />}
                      {group.privacy === 'private' ? 'Private' : 'Public'}
                    </span>
                  </div>

                  <div className="p-4 pt-3">
                    <h3
                      onClick={() => setSelectedGroupId(group.id)}
                      className="flex min-w-0 items-center gap-1 text-sm font-bold text-slate-900 hover:text-[#0B5C3F] cursor-pointer"
                    >
                      <span className="truncate">{group.name}</span>
                      {group.isVerified && <VerifiedBadge size={14} title="Verified Group" />}
                    </h3>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      {group.members?.length || 0} {(group.members?.length || 0) === 1 ? 'member' : 'members'}
                    </p>

                    <p className="text-xs text-slate-600 line-clamp-2 mt-2 leading-relaxed">
                      {group.description || 'No description provided.'}
                    </p>
                  </div>
                </div>

                <div className="p-4 pt-2 border-t border-slate-100 flex items-center gap-2">
                  <button
                    onClick={() => isMember || requested ? handleLeaveGroup(group.id) : handleJoinGroup(group.id)}
                    className={`flex-1 py-1.5 rounded-md text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ${
                      isMember || requested
                        ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                        : 'bg-[#0B5C3F] text-white hover:bg-[#094A33]'
                    }`}
                  >
                    {isMember ? <UserCheck size={14} /> : requested ? <Clock size={14} /> : <UserPlus size={14} />}
                    {isMember ? 'Joined' : requested ? 'Requested' : group.privacy !== 'public' || group.whoCanJoin === 'approval' ? 'Ask to join' : 'Join'}
                  </button>

                  <button
                    onClick={() => setSelectedGroupId(group.id)}
                    className="px-3 py-1.5 rounded-md text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 transition cursor-pointer"
                  >
                    View
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* CREATE GROUP MODAL */}
      {isCreateModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-lg max-w-lg w-full p-6 border border-[#DADDE1] space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2 text-slate-900 font-black text-lg">
                <Users2 size={20} className="text-[#0B5C3F]" />
                <h3>Create New Group</h3>
              </div>
              <button
                onClick={() => setIsCreateModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 text-sm font-bold cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCreateGroup} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Group Name *
                </label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Freetown Developers & Builders"
                  className="w-full text-sm p-2.5 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Privacy *
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setNewPrivacy('public')}
                    className={`p-3 rounded-md border text-left cursor-pointer transition ${
                      newPrivacy === 'public'
                        ? 'border-[#0B5C3F] bg-[#E7F1EC] text-[#0B5C3F]'
                        : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-bold text-xs">
                      <Globe size={14} className="text-[#0B5C3F]" />
                      Public
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1">Anyone can see who is in the group and what they post.</p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setNewPrivacy('private')}
                    className={`p-3 rounded-md border text-left cursor-pointer transition ${
                      newPrivacy === 'private'
                        ? 'border-[#0B5C3F] bg-[#E7F1EC] text-[#0B5C3F]'
                        : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-bold text-xs">
                      <Lock size={14} className="text-[#0B5C3F]" />
                      Private
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1">Only members can see who is in the group and what they post.</p>
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Description
                </label>
                <textarea
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                  rows={2}
                  placeholder="What is the purpose of this group?"
                  className="w-full text-sm p-2.5 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30 resize-none"
                />
              </div>

              <ImagePicker label="Cover photo" variant="cover" value={newCover} onChange={setNewCover} fallbackName={newName} />
              <ImagePicker label="Group profile picture" variant="avatar" value={newAvatar} onChange={setNewAvatar} fallbackName={newName} />

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsCreateModalOpen(false)}
                  className="px-4 py-2 rounded-md text-sm font-semibold text-slate-600 hover:bg-slate-100 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isCreating || !newName.trim()}
                  className="px-5 py-2 rounded-md text-sm font-bold bg-[#0B5C3F] text-white hover:bg-[#094A33] transition disabled:opacity-50 cursor-pointer"
                >
                  {isCreating ? 'Creating Group...' : 'Create Group'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
