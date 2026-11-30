import { VerifiedBadge } from '../components/VerifiedBadge';
import { PostPhotosButton, PostPhotosPreview, PostPhotosView, usePostPhotos } from '../components/PostPhotos';
import { APPROVAL_MESSAGES, ApprovalToggle, ModerationTabs, PendingPostCard, WaitingBadge } from '../components/PostApproval';
import { ImagePicker } from '../components/ImagePicker';
import { UserAvatar } from '../components/UserAvatar';
import { initialsAvatar, initialsOf } from '../utils/avatar';
import React, { useState, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { Group } from '../types';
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
  AlertCircle
} from 'lucide-react';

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
  const [isEditingPhotos, setIsEditingPhotos] = useState(false);
  const [editAvatar, setEditAvatar] = useState('');
  const [editCover, setEditCover] = useState('');
  const [isSavingPhotos, setIsSavingPhotos] = useState(false);
  const [editApproval, setEditApproval] = useState(true);

  // Post approval: admin's Posts / Pending Posts tabs, member's "waiting" note
  const [feedTab, setFeedTab] = useState<'posts' | 'pending'>('posts');
  const [moderatingId, setModeratingId] = useState('');
  const [postNotice, setPostNotice] = useState('');

  // Group Post creation
  const [groupPostContent, setGroupPostContent] = useState('');
  const postPhotos = usePostPhotos();
  const [isPosting, setIsPosting] = useState(false);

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

  const handleSavePhotos = async () => {
    if (!selectedGroupId) return;
    setIsSavingPhotos(true);
    try {
      const updated = await api.updateGroup(selectedGroupId, { avatar: editAvatar, cover: editCover, postApproval: editApproval });
      setGroups(prev => prev.map(g => (g.id === updated.id ? { ...g, ...updated } : g)));
      setIsEditingPhotos(false);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Could not save the settings. Please try again.');
    } finally {
      setIsSavingPhotos(false);
    }
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setIsCreating(true);
    try {
      const created = await api.createGroup({
        name: newName.trim(),
        privacy: newPrivacy,
        description: newDescription.trim(),
        cover: newCover.trim(),
        avatar: newAvatar.trim()
      });
      setGroups(prev => [created, ...prev]);
      setIsCreateModalOpen(false);
      setNewName('');
      setNewDescription('');
      setNewCover('');
      setNewAvatar('');
      setSelectedGroupId(created.id);
    } catch (e: any) {
      alert(e.message || 'Failed to create group');
    } finally {
      setIsCreating(false);
    }
  };

  const handleJoinGroup = async (groupId: string) => {
    try {
      const updated = await api.joinGroup(groupId);
      setGroups(prev => prev.map(g => g.id === groupId ? updated : g));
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

  const handleCreateGroupPost = async (groupId: string) => {
    if (!groupPostContent.trim() && postPhotos.photos.length === 0) return;
    setIsPosting(true);
    setPostNotice('');
    try {
      // Photos go to cloud storage first; the post keeps all their links: images: [url1, url2, ...].
      const images = await postPhotos.uploadAll('echat/groups');
      const newPost = await api.createGroupPost(groupId, {
        content: groupPostContent.trim(),
        ...(images.length ? { images } : {})
      });
      setGroups(prev => prev.map(g => {
        if (g.id === groupId) {
          return {
            ...g,
            posts: [newPost, ...(g.posts || [])]
          };
        }
        return g;
      }));
      setGroupPostContent('');
      postPhotos.clear();
      setPostNotice(newPost.status === 'pending' ? APPROVAL_MESSAGES.waiting : '');
    } catch (e: any) {
      postPhotos.setMessage(e?.message || 'Could not post to the group. Try again.');
    } finally {
      setIsPosting(false);
    }
  };

  // Owner asks Echat for the blue badge (Admin Dashboard shows it as Pending).
  const [requestingBadge, setRequestingBadge] = useState(false);
  const requestBadge = async () => {
    if (!selectedGroupId) return;
    setRequestingBadge(true);
    try {
      const updated = await api.requestPlaceVerification('groups', selectedGroupId) as Group;
      setGroups(prev => prev.map(g => g.id === updated.id ? { ...g, verificationRequestedAt: updated.verificationRequestedAt } : g));
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Could not send the request');
    } finally {
      setRequestingBadge(false);
    }
  };

  const handleDeclinePost = async (groupId: string, postId: string) => {
    setModeratingId(postId);
    try {
      await api.declineGroupPost(groupId, postId);
      setGroups(prev => prev.map(g => g.id === groupId ? { ...g, posts: (g.posts || []).filter(p => p.id !== postId) } : g));
    } catch (e: any) {
      alert(e.message || 'Could not decline this post');
    } finally {
      setModeratingId('');
    }
  };

  const handleApprovePost = async (groupId: string, postId: string) => {
    setModeratingId(postId);
    try {
      await api.approveGroupPost(groupId, postId);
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
      alert(e.message || 'Failed to approve post');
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
    const isOwner = activeGroup.ownerId === user?.id || isDeveloper;
    const isMember = user ? (activeGroup.members && activeGroup.members.includes(user.id)) : false;
    const approvedPosts = (activeGroup.posts || []).filter(p => p.status === 'approved');
    const pendingPosts = (activeGroup.posts || []).filter(p => p.status === 'pending');
    // Feed: approved posts, plus my own posts still waiting (only I can see them; the admin sees all in Pending Posts).
    const feedPosts = (activeGroup.posts || []).filter(p => p.status === 'approved' || (!isOwner && p.status === 'pending' && p.authorId === user?.id));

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

        {/* Group Banner & Header */}
        <div className="bg-white rounded-lg border border-[#DADDE1] overflow-hidden">
          <div className="h-44 sm:h-56 w-full bg-slate-800 relative">
            {activeGroup.cover ? <img src={activeGroup.cover} alt={activeGroup.name} className="w-full h-full object-cover" /> : <GroupCoverFallback name={activeGroup.name} />}
            {activeGroup.cover && <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent" />}
            {user && (user.id === activeGroup.ownerId || isDeveloper) && (
              <button
                onClick={() => {
                  setEditAvatar(activeGroup.avatar || '');
                  setEditCover(activeGroup.cover || '');
                  setEditApproval(activeGroup.postApproval !== false);
                  setIsEditingPhotos(v => !v);
                }}
                className="absolute top-3 right-3 px-3.5 py-2 rounded-md bg-white/90 hover:bg-white text-slate-800 text-xs font-bold shadow cursor-pointer"
              >
                {isEditingPhotos ? 'Close' : 'Settings'}
              </button>
            )}
          </div>

          {isEditingPhotos && (
            <div className="px-6 pt-4 pb-2 border-b border-slate-200 bg-slate-50 grid gap-4 sm:grid-cols-2">
              <ImagePicker label="Cover photo" variant="cover" value={editCover} onChange={setEditCover} fallbackName={activeGroup.name} />
              <ImagePicker label="Group profile picture" variant="avatar" value={editAvatar} onChange={setEditAvatar} fallbackName={activeGroup.name} />
              <div className="sm:col-span-2"><ApprovalToggle place="group" value={editApproval} onChange={setEditApproval} disabled={isSavingPhotos} /></div>
              {!activeGroup.isVerified && user?.id === activeGroup.ownerId && (
                <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#DADDE1] bg-white p-3">
                  <div className="min-w-0"><p className="text-sm font-semibold text-[#1A1A1A]">Verification</p><p className="text-xs text-[#65676B]">{activeGroup.verificationRequestedAt ? 'Pending: the Echat admin will check your request.' : 'Ask Echat for the blue badge.'}</p></div>
                  {!activeGroup.verificationRequestedAt && <button type="button" disabled={requestingBadge} onClick={() => void requestBadge()} className="rounded-md bg-[#F0F2F5] px-3 py-2 text-xs font-semibold text-[#1A1A1A] hover:bg-[#E4E6EB] disabled:opacity-60">Request verification</button>}
                </div>
              )}
              <div className="sm:col-span-2 flex justify-end pb-3">
                <button
                  onClick={handleSavePhotos}
                  disabled={isSavingPhotos}
                  className="px-5 py-2 rounded-md bg-[#0B5C3F] hover:bg-[#094A33] disabled:opacity-60 text-white text-sm font-bold cursor-pointer"
                >
                  {isSavingPhotos ? 'Saving...' : 'Save settings'}
                </button>
              </div>
            </div>
          )}

          <div className="p-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3 sm:items-center sm:gap-4">
                <img
                  src={activeGroup.avatar || initialsAvatar(activeGroup.name)}
                  alt={activeGroup.name}
                  className="w-14 h-14 rounded-lg object-cover border border-[#DADDE1] bg-slate-100 shrink-0 sm:w-16 sm:h-16"
                />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <h1 className="min-w-0 break-words text-xl sm:text-2xl font-black leading-tight text-slate-900">{activeGroup.name}{activeGroup.isVerified && <span className="ml-1.5 inline-block align-[-3px]"><VerifiedBadge size={20} title="Verified Group" /></span>}</h1>
                  <span className={`shrink-0 whitespace-nowrap text-xs font-bold px-2 py-0.5 rounded-full flex items-center gap-1 ${
                    activeGroup.privacy === 'private' ? 'bg-[#E4E6EB] text-[#1A1A1A]' : 'bg-[#E7F1EC] text-[#0B5C3F]'
                  }`}>
                    {activeGroup.privacy === 'private' ? <Lock size={12} /> : <Globe size={12} />}
                    {activeGroup.privacy === 'private' ? 'Private Group' : 'Public Group'}
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  {activeGroup.members?.length || 0} {(activeGroup.members?.length || 0) === 1 ? 'member' : 'members'} • Managed by <strong className="text-slate-700">{activeGroup.ownerName || 'Admin'}</strong>
                </p>
              </div>
              </div>

              {/* Join / Leave Buttons */}
              <div className="flex items-center gap-2">
                {isMember ? (
                  <button
                    onClick={() => handleLeaveGroup(activeGroup.id)}
                    className="px-4 py-2 rounded-md text-sm font-bold bg-slate-100 text-slate-700 hover:bg-red-50 hover:text-red-600 transition flex items-center gap-1.5 cursor-pointer"
                  >
                    <LogOut size={16} />
                    Leave Group
                  </button>
                ) : (
                  <button
                    onClick={() => handleJoinGroup(activeGroup.id)}
                    className="px-5 py-2 rounded-md text-sm font-bold bg-[#0B5C3F] text-white hover:bg-[#094A33] transition flex items-center gap-1.5 cursor-pointer"
                  >
                    <UserPlus size={16} />
                    Join Group
                  </button>
                )}
              </div>
            </div>

            {/* Description */}
            {activeGroup.description && (
              <p className="text-sm text-slate-600 mt-3 pt-3 border-t border-slate-100 leading-relaxed">
                {activeGroup.description}
              </p>
            )}
          </div>
        </div>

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
        {isMember ? (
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
            <PostPhotosPreview state={postPhotos} disabled={isPosting} />
            <div className="mt-2 flex flex-col sm:flex-row gap-2 items-center justify-between">
              <PostPhotosButton state={postPhotos} disabled={isPosting} className="w-full justify-center sm:w-auto" />
              <button
                onClick={() => handleCreateGroupPost(activeGroup.id)}
                disabled={isPosting || (!groupPostContent.trim() && postPhotos.photos.length === 0)}
                className="w-full sm:w-auto px-4 py-2 bg-[#0B5C3F] text-white rounded-md text-xs font-bold hover:bg-[#094A33] transition flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                <Send size={14} />
                {isPosting ? (postPhotos.uploading ? 'Uploading…' : 'Posting...') : 'Post to Group'}
              </button>
            </div>
            {postNotice && <p role="status" className="mt-2 rounded-md bg-[#E7F1EC] px-3 py-2 text-xs font-semibold text-[#0B5C3F]">{postNotice}</p>}
          </div>
        ) : (
          <div className="bg-[#F0F2F5] rounded-lg border border-[#DADDE1] p-4 text-center">
            <AlertCircle size={24} className="mx-auto text-[#0B5C3F] mb-1" />
            <p className="text-xs font-bold text-[#1A1A1A]">Join this group to post and participate in discussions</p>
            <button
              onClick={() => handleJoinGroup(activeGroup.id)}
              className="mt-2 px-4 py-1.5 bg-[#0B5C3F] text-white rounded-md text-xs font-bold hover:bg-[#094A33] cursor-pointer"
            >
              Join group
            </button>
          </div>
        )}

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
              <div key={post.id} className="bg-white rounded-lg border border-[#DADDE1] p-4 space-y-3">
                <div className="flex items-center gap-3">
                  <UserAvatar src={post.authorAvatar} name={post.authorName || 'eChat member'} size={40} />
                  <div className="min-w-0">
                    <h4 className="text-sm font-bold text-slate-900">{post.authorName}</h4>
                    <span className="text-[11px] text-slate-400">
                      {new Date(post.createdAt).toLocaleDateString()} at {new Date(post.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                </div>

                <p className="text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
                  {post.content}
                </p>

                <PostPhotosView images={post.images} mediaUrl={post.mediaUrl} mediaType={post.mediaType} alt={`Photo by ${post.authorName}`} />
                {post.status === 'pending' && <WaitingBadge />}
              </div>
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
                    onClick={() => isMember ? handleLeaveGroup(group.id) : handleJoinGroup(group.id)}
                    className={`flex-1 py-1.5 rounded-md text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ${
                      isMember
                        ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                        : 'bg-[#0B5C3F] text-white hover:bg-[#094A33]'
                    }`}
                  >
                    {isMember ? <UserCheck size={14} /> : <UserPlus size={14} />}
                    {isMember ? 'Joined' : 'Join'}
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
