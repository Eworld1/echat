import { AdminOverview } from './admin/AdminOverview';
import { VerificationRequestsAdmin } from './admin/VerificationRequestsAdmin';
import { PlaceVerificationAdmin } from './admin/PlaceVerificationAdmin';
import { readAdminCache, writeAdminCache } from './admin/adminCache';
import { AdminUsers } from './admin/AdminUsers';
import { AdminAnnouncements } from './admin/AdminAnnouncements';
import { AdminActivity } from './admin/AdminActivity';
import { LiveAccessAdmin } from './admin/LiveAccessAdmin';
import { EchatAISettings } from './admin/EchatAISettings';
import { banLiveUser, listenAdminLiveReports, resolveLiveReport } from '../services/liveDiscovery';
import React, { useState, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { AdminStats, User, Post, SiteConfig } from '../types';
import { VerifiedBadge } from './VerifiedBadge';
import { UserAvatar } from './UserAvatar';
import {
  ShieldAlert,
  Users,
  FileText,
  MessageSquare,
  AlertTriangle,
  Lock,
  Unlock,
  Trash2,
  CheckCircle,
  Activity,
  Terminal,
  RefreshCw,
  Eye,
  Edit3,
  Camera,
  Check,
  Bot,
  Radio,
  BadgeCheck,
  BarChart3,
  Megaphone,
  Shield
} from 'lucide-react';
import { echatConfirm, echatAlert } from './EchatDialog';
import { friendlyError } from '../services/friendlyError';

interface AdminDashboardProps {
  onViewProfile: (userId: string) => void;
  onOpenGoLive?: () => void;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({ onViewProfile, onOpenGoLive }) => {
  const { user, isDeveloper, updateUser } = useAuth();
  const canAdmin = Boolean(user && (user.email?.toLowerCase().trim() === 'eldermoses89@gmail.com' || user.role === 'admin' || user.role === 'super_admin' || isDeveloper || (user as User & {isAdmin?:boolean}).isAdmin));
  const canSuperAdmin = Boolean(user && (user.role === 'super_admin' || isDeveloper));
  const [setupPassword, setSetupPassword] = useState('');
  const [isClaiming, setIsClaiming] = useState(false);
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [usersList, setUsersList] = useState<User[]>([]);
  const [reportedPosts, setReportedPosts] = useState<Post[]>([]);
  const [liveReports, setLiveReports] = useState<Array<{ id: string; reporterId: string; targetUserId: string; streamId?: string; reason: string; createdAt: number; status: string }>>([]);
  const [activeTab, setActiveTab] = useState<'overview' | 'users' | 'reports' | 'announce' | 'activity' | 'profile' | 'welcome' | 'liveAccess' | 'verification' | 'ai'>('overview');
  const [pendingLiveRequests, setPendingLiveRequests] = useState(0);
  const [verifyTab, setVerifyTab] = useState<'users' | 'pages' | 'groups'>('users');
  const [userSearch, setUserSearch] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Developer Profile Controls (Task 2)
  const [devName, setDevName] = useState(user?.name || '');
  const [devAvatar, setDevAvatar] = useState(user?.avatar || '');
  const [devBio, setDevBio] = useState(user?.bio || '');
  const [devLocation, setDevLocation] = useState(user?.location || '');
  const [devWork, setDevWork] = useState(user?.work || '');
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [welcomeConfig, setWelcomeConfig] = useState<SiteConfig>({});
  const [isSavingWelcome, setIsSavingWelcome] = useState(false);

  useEffect(() => {
    if (user) {
      setDevName(user.name);
      setDevAvatar(user.avatar);
      setDevBio(user.bio || '');
      setDevLocation(user.location || '');
      setDevWork(user.work || '');
    }
  }, [user]);

  useEffect(() => {
    if (canAdmin) api.getSiteConfig().then(setWelcomeConfig).catch(err => setErrorMsg(friendlyError(err, 'Could not load welcome page settings')));
  }, [canAdmin]);

  useEffect(() => {
    if (!canAdmin) { setLiveReports([]); return; }
    return listenAdminLiveReports(setLiveReports, error => setErrorMsg(friendlyError(error, 'Could not load live reports')));
  }, [canAdmin]);

  const handleClaimAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!setupPassword.trim()) return;
    setIsClaiming(true);
    setErrorMsg('');
    try {
      const { user: claimed } = await api.claimAdmin(setupPassword.trim());
      updateUser(claimed);
      setSetupPassword('');
      setSuccessMsg('Admin access activated.');
      await loadAdminData();
    } catch (err) {
      setErrorMsg(friendlyError(err, 'Could not claim admin access'));
    } finally {
      setIsClaiming(false);
    }
  };

  const [statsSyncedAt, setStatsSyncedAt] = useState<number | null>(null);

  /** Sync Stats is manual: opening the console uses the cached copy (up to 10 minutes old). */
  const loadAdminData = async (force = true) => {
    type Snapshot = { s: AdminStats; u: User[]; r: Post[]; live: number };
    const cached = force ? null : readAdminCache<Snapshot>('dashboard');
    if (cached) {
      setStats(cached.value.s); setUsersList(cached.value.u); setReportedPosts(cached.value.r); setPendingLiveRequests(cached.value.live);
      setStatsSyncedAt(cached.at);
      return;
    }
    setIsRefreshing(true);
    setErrorMsg('');
    try {
      const [s, u, r] = await Promise.all([
        api.getAdminStats(),
        api.getAdminUsers(),
        api.getAdminReports()
      ]);
      setStats(s);
      setUsersList(u);
      setReportedPosts(r);
      let live = 0;
      try { live = (await api.getAdminLiveAccess()).requests.length; } catch { live = 0; }
      setPendingLiveRequests(live);
      setStatsSyncedAt(writeAdminCache<Snapshot>('dashboard', { s, u, r, live }));
    } catch (err: any) {
      setErrorMsg(friendlyError(err, 'Access denied'));
    } finally {
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    if (canAdmin) {
      void loadAdminData(false);
    }
  }, [canAdmin]);

  // Task 1: 100% Gated - Only my developer account can see and access it
  const ADMIN_EMAIL = 'eldermoses89@gmail.com';
  const isAuthorized = Boolean(user && (user.email?.toLowerCase().trim() === ADMIN_EMAIL || user.role === 'admin' || user.role === 'super_admin' || (user as User & {isAdmin?:boolean}).isAdmin));

  if (!isAuthorized) {
    return (
      <div className="ec-human max-w-md mx-auto my-16 bg-white rounded-lg p-8 border border-[#DADDE1] text-center">
        <div className="w-16 h-16 rounded-full bg-[#F0F2F5] text-slate-400 flex items-center justify-center mx-auto mb-4">
          <Lock size={32} />
        </div>
        <h2 className="text-xl font-bold text-slate-900">Page not found</h2>
        <p className="text-xs text-slate-500 mt-2 leading-relaxed">
          This page is only for eChat admins.
        </p>
        <button
          onClick={() => onViewProfile(user?.id || '')}
          className="mt-5 px-5 py-2.5 bg-[#0B5C3F] hover:bg-[#094A33] text-white rounded-md text-xs font-bold transition shadow-sm cursor-pointer"
        >
          Back to eChat
        </button>
      </div>
    );
  }

  const handleToggleBlock = async (userId: string) => {
    try {
      const updated = await api.toggleBlockUser(userId);
      setUsersList(prev => prev.map(u => u.id === updated.id ? updated : u));
      loadAdminData();
    } catch (err: any) {
      echatAlert(friendlyError(err));
    }
  };

  const handleDismissReport = async (postId: string) => {
    try {
      await api.dismissReport(postId);
      setReportedPosts(prev => prev.filter(p => p.id !== postId));
      loadAdminData();
    } catch (err: any) {
      echatAlert(friendlyError(err));
    }
  };

  const handleDeleteReportedPost = async (postId: string) => {
    if (!(await echatConfirm({ title: 'Delete reported post?', message: 'This post will be deleted from eChat for good.', confirmLabel: 'Delete', danger: true }))) return;
    try {
      await api.deletePost(postId);
      setReportedPosts(prev => prev.filter(p => p.id !== postId));
      loadAdminData();
    } catch (err: any) {
      echatAlert(friendlyError(err));
    }
  };

  const handleResolveLiveReport = async (reportId: string, status: 'reviewed' | 'dismissed') => {
    try { await resolveLiveReport(reportId, status); }
    catch (err) { setErrorMsg(friendlyError(err, 'Could not update live report')); }
  };

  const handleEndReportedLive = async (report: typeof liveReports[number]) => {
    if (!report.streamId || !(await echatConfirm({ title: 'End this live?', message: 'The reported live broadcast will stop for everyone.', confirmLabel: 'End live', danger: true }))) return;
    try { await api.stopLive(report.streamId); await handleResolveLiveReport(report.id, 'reviewed'); }
    catch (err) { setErrorMsg(friendlyError(err, 'Could not end live stream')); }
  };

  const handleBanReportedUser = async (report: typeof liveReports[number]) => {
    if (!(await echatConfirm({ title: 'Block this user?', message: 'They will be blocked and lose Go Live access.', confirmLabel: 'Block', danger: true }))) return;
    try {
      await banLiveUser(report.targetUserId);
      if (report.streamId) await api.stopLive(report.streamId).catch(() => {});
      await handleResolveLiveReport(report.id, 'reviewed');
    } catch (err) { setErrorMsg(friendlyError(err, 'Could not block user')); }
  };

  const handleSaveDeveloperProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingProfile(true);
    setSuccessMsg('');
    setErrorMsg('');
    try {
      await api.updateDeveloperProfile({
        name: devName,
        avatar: devAvatar,
        bio: devBio,
        location: devLocation,
        work: devWork
      });
      setSuccessMsg('Profile saved.');
      loadAdminData();
    } catch (err: any) {
      setErrorMsg(friendlyError(err, 'Failed to update developer profile'));
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleVerifySelf = async () => {
    setIsVerifying(true);
    setSuccessMsg('');
    setErrorMsg('');
    try {
      await api.verifySelf();
      setSuccessMsg('Your account is verified.');
      loadAdminData();
    } catch (err: any) {
      setErrorMsg(friendlyError(err, 'Failed to verify account'));
    } finally {
      setIsVerifying(false);
    }
  };

  const handleSaveWelcome = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingWelcome(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const saved = await api.updateSiteConfig(welcomeConfig);
      setWelcomeConfig(saved);
      setSuccessMsg('Welcome page saved.');
    } catch (err) {
      setErrorMsg(friendlyError(err, 'Could not save welcome page settings'));
    } finally {
      setIsSavingWelcome(false);
    }
  };


  const filteredUsers = usersList.filter(u =>
    u.name.toLowerCase().includes(userSearch.toLowerCase()) ||
    u.email.toLowerCase().includes(userSearch.toLowerCase())
  );

  return (
    <div className="ec-human max-w-6xl mx-auto px-0 pb-16 sm:px-2">
      {/* Admin header: plain white card, green tabs */}
      <div className="mb-4 rounded-lg border border-[#DADDE1] bg-white">
        <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-[#1A1A1A]">Admin dashboard</h1>
            <p className="mt-0.5 truncate text-[13px] text-[#65676B]">
              Signed in as <span className="font-semibold text-[#1A1A1A]">{user?.name}</span> ({user?.email})
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {statsSyncedAt && <span className="hidden text-xs text-[#65676B] sm:inline">Updated {new Date(statsSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>}
            <button
              onClick={() => void loadAdminData(true)}
              disabled={isRefreshing}
              title="Load the latest numbers"
              className="flex h-9 items-center gap-1.5 rounded-md bg-[#E4E6EB] px-3 text-[13px] font-semibold text-[#1A1A1A] transition hover:bg-[#D8DADF] disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw size={14} className={isRefreshing ? 'animate-spin' : ''} />
              Refresh
            </button>
            {onOpenGoLive && (
              <button
                onClick={onOpenGoLive}
                className="flex h-9 items-center gap-1.5 rounded-md bg-[#E41E3F] px-3 text-[13px] font-semibold text-white transition hover:bg-[#C8102E] cursor-pointer"
              >
                <Radio size={14} />
                Go Live
              </button>
            )}
            <button
              onClick={() => onViewProfile(user?.id || '')}
              className="flex h-9 items-center rounded-md bg-[#0B5C3F] px-3 text-[13px] font-semibold text-white transition hover:bg-[#094A33] cursor-pointer"
            >
              View profile
            </button>
          </div>
        </div>

        {/* Tab switcher */}
        <div className="flex items-center gap-1 overflow-x-auto border-t border-[#E4E6EB] px-2">
          {([
            ['overview', 'Overview', <BarChart3 key="o" size={15} />],
            ['users', 'Users', <Users key="u" size={15} />],
            ['reports', 'Reports', <AlertTriangle key="r" size={15} />],
            ['announce', 'Announcements', <Megaphone key="a" size={15} />],
            ['activity', 'Activity log', <Terminal key="l" size={15} />],
            ['profile', 'My profile', <Shield key="p" size={15} />],
            ['welcome', 'Welcome page', <Edit3 key="w" size={15} />],
            ['liveAccess', 'Live access', <Radio key="live" size={15} />],
            ['verification', 'Verification', <BadgeCheck key="vr" size={15} />],
            ['ai', 'Ask eChat AI', <Bot key="ai" size={15} />]
          ] as const).filter(([id]) => (id !== 'liveAccess' && id !== 'ai' && id !== 'verification') || (id === 'ai' ? canSuperAdmin : isDeveloper)).map(([id, label, icon]) => (
            <button
              key={id}
              onClick={() => setActiveTab(id)}
              className={`-mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-[3px] px-3 py-2.5 text-[13px] font-semibold transition cursor-pointer ${
                activeTab === id ? 'border-[#0B5C3F] text-[#0B5C3F]' : 'border-transparent text-[#65676B] hover:bg-[#F0F2F5]'
              }`}
            >
              {icon}
              {label}
              {id === 'reports' && reportedPosts.length + liveReports.length > 0 && (
                <span className="rounded-full bg-[#E41E3F] px-1.5 text-[10px] font-bold text-white">{reportedPosts.length + liveReports.length}</span>
              )}
              {id === 'liveAccess' && pendingLiveRequests > 0 && <span className="rounded-full bg-[#E41E3F] px-1.5 text-[10px] font-bold text-white">{pendingLiveRequests}</span>}
            </button>
          ))}
        </div>
      </div>

      {successMsg && (
        <div className="mb-6 p-4 bg-[#E7F1EC] border border-[#CFE3D8] rounded-lg text-[#0B5C3F] text-xs font-bold flex items-center gap-2 animate-in fade-in">
          <CheckCircle size={16} className="text-[#0B5C3F] shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-lg text-red-700 text-xs font-bold flex items-center gap-2 animate-in fade-in">
          <AlertTriangle size={16} className="text-red-600 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* The server only trusts admins it has verified: enter the setup password once to activate. */}
      {errorMsg.includes('Access denied') && (
        <form onSubmit={handleClaimAdmin} className="mb-6 p-5 bg-white border border-[#DADDE1] rounded-lg space-y-3">
          <p className="text-sm font-bold text-slate-900">Activate admin access</p>
          <p className="text-xs text-slate-500">
            Enter the admin setup password you set as <code>ADMIN_BOOTSTRAP_PASSWORD</code> on your server.
          </p>
          <div className="flex gap-2">
            <input
              type="password"
              value={setupPassword}
              onChange={e => setSetupPassword(e.target.value)}
              placeholder="Admin setup password"
              autoComplete="off"
              className="flex-1 p-2.5 bg-slate-50 border border-slate-200 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30"
            />
            <button
              type="submit"
              disabled={isClaiming || !setupPassword.trim()}
              className="px-4 py-2.5 rounded-md bg-[#0B5C3F] hover:bg-[#094A33] disabled:opacity-60 text-white text-sm font-bold"
            >
              {isClaiming ? 'Checking...' : 'Activate'}
            </button>
          </div>
        </form>
      )}

      {/* TAB 0: DEVELOPER PROFILE CONTROLS (TASK 2 & 5) */}
      {activeTab === 'profile' && (
        <div className="space-y-6 animate-in fade-in">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            
            {/* Left Card: Live Avatar & Verified Status Control */}
            <div className="bg-white rounded-lg p-6 shadow-xs border border-slate-200 flex flex-col items-center text-center">
              <div className="relative mb-3">
                <UserAvatar src={devAvatar || user?.avatar} name={devName || user?.name || ''} size={112} className="ring-1 ring-[#DADDE1]" />
              </div>

              <div className="flex items-center gap-1.5 justify-center mb-1">
                <h3 className="text-lg font-bold text-slate-900">{devName || user?.name}</h3>
                <VerifiedBadge size={16} />
              </div>
              <p className="text-[13px] text-[#65676B] font-semibold">
                eChat developer
              </p>
              <p className="text-xs text-slate-400 mt-1">{user?.email}</p>

              <div className="w-full mt-5 pt-4 border-t border-slate-100 space-y-3">
                <div className="flex items-center justify-between text-xs font-semibold px-2">
                  <span className="text-slate-500">Verified badge</span>
                  <span className="text-[#0B5C3F] font-bold flex items-center gap-1">
                    <CheckCircle size={14} /> Active
                  </span>
                </div>

                <div className="flex items-center justify-between text-xs font-semibold px-2">
                  <span className="text-slate-500">Boosts</span>
                  <span className="text-[#0B5C3F] font-bold">
                    {user?.boostsCount || 0}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={handleVerifySelf}
                  disabled={isVerifying}
                  className="w-full py-2.5 bg-[#E7F1EC] hover:bg-[#CFE3D8] text-[#0B5C3F] font-bold text-xs rounded-md transition flex items-center justify-center gap-1.5 border border-[#CFE3D8] cursor-pointer"
                >
                  <BadgeCheck size={16} className="text-[#0B5C3F]" />
                  {isVerifying ? 'Checking…' : 'Verify my account again'}
                </button>
              </div>
            </div>

            {/* Right 2-Cols: Edit Form for Instant Everywhere Updates */}
            <div className="lg:col-span-2 bg-white rounded-lg p-6 sm:p-8 shadow-xs border border-slate-200">
              <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-100">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Edit your profile
                  </h3>
                  <p className="text-xs text-slate-500">
                    Changes show on your posts, comments and chats.
                  </p>
                </div>
              </div>

              <form onSubmit={handleSaveDeveloperProfile} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Name
                    </label>
                    <input
                      type="text"
                      value={devName}
                      onChange={e => setDevName(e.target.value)}
                      placeholder="e.g. Elder Moses"
                      className="w-full p-3 bg-slate-50 border border-slate-200 rounded-md text-xs font-medium focus:bg-white focus:border-[#0B5C3F] focus:outline-hidden transition"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Location
                    </label>
                    <input
                      type="text"
                      value={devLocation}
                      onChange={e => setDevLocation(e.target.value)}
                      placeholder="e.g. Freetown, Sierra Leone"
                      className="w-full p-3 bg-slate-50 border border-slate-200 rounded-md text-xs font-medium focus:bg-white focus:border-[#0B5C3F] focus:outline-hidden transition"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Profile photo link
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="url"
                      value={devAvatar}
                      onChange={e => setDevAvatar(e.target.value)}
                      placeholder="https://…"
                      className="flex-1 p-3 bg-slate-50 border border-slate-200 rounded-md text-xs font-medium focus:bg-white focus:border-[#0B5C3F] focus:outline-hidden transition"
                      required
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Work
                  </label>
                  <input
                    type="text"
                    value={devWork}
                    onChange={e => setDevWork(e.target.value)}
                    placeholder="e.g. Founder, eChat"
                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-md text-xs font-medium focus:bg-white focus:border-[#0B5C3F] focus:outline-hidden transition"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Bio
                  </label>
                  <textarea
                    rows={3}
                    value={devBio}
                    onChange={e => setDevBio(e.target.value)}
                    placeholder="A few words about you"
                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-md text-xs font-medium focus:bg-white focus:border-[#0B5C3F] focus:outline-hidden transition"
                  />
                </div>

                <div className="pt-2 flex items-center justify-end gap-3">
                  <button
                    type="submit"
                    disabled={isSavingProfile}
                    className="px-6 py-3 bg-[#0B5C3F] hover:bg-[#094A33] disabled:opacity-50 text-white font-bold text-xs rounded-md shadow-sm transition cursor-pointer flex items-center gap-2"
                  >
                    <Check size={16} />
                    {isSavingProfile ? 'Saving…' : 'Save profile'}
                  </button>
                </div>
              </form>
            </div>

          </div>
        </div>
      )}

      {/* TAB 1: ANALYTICS OVERVIEW */}
      {activeTab === 'overview' && (
        <AdminOverview
          onlineUsers={stats?.onlineUsers ?? 0}
          pendingReports={reportedPosts.length}
          onOpenReports={() => setActiveTab('reports')}
        />
      )}

      {activeTab === 'users' && user && (
        <AdminUsers currentUserId={user.id} onViewProfile={onViewProfile} onChanged={loadAdminData} />
      )}

      {activeTab === 'reports' && (
        <div className="space-y-6">
        <div className="bg-white rounded-lg p-6 shadow-xs border border-slate-200">
          <div className="mb-6">
            <h3 className="text-base font-bold text-slate-900">Reported posts</h3>
            <p className="text-xs text-slate-500">Check posts people reported. Remove anything that breaks the rules.</p>
          </div>

          {reportedPosts.length === 0 ? (
            <div className="p-12 text-center text-slate-400">
              <CheckCircle size={40} className="mx-auto mb-2 text-[#0B5C3F] opacity-80" />
              <p className="text-sm font-bold text-slate-700">Nothing to review</p>
              <p className="text-xs text-slate-400 mt-1">No one has reported a post.</p>
            </div>
          ) : (
            <div className="space-y-4">
              {reportedPosts.map(p => (
                <div key={p.id} className="p-4 rounded-lg border border-red-200 bg-red-50/40 flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="space-y-1 max-w-xl">
                    <div className="flex items-center gap-2">
                      <span className="bg-red-500 text-white text-[10px] font-bold px-2 py-0.5 rounded-full">
                        Reported
                      </span>
                      <span className="text-xs font-bold text-slate-800">Author: {p.author?.name || 'Unknown User'}</span>
                      <span className="text-xs text-slate-400">• Post ID: {p.id}</span>
                    </div>

                    <p className="text-xs font-semibold text-red-700">
                      Reason: "{p.reportReason || 'Inappropriate content'}"
                    </p>

                    <p className="text-xs text-slate-700 bg-white p-3 rounded-md border border-red-100 mt-2">
                      {p.content || '[Media only post]'}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleDismissReport(p.id)}
                      className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-md text-xs font-bold transition"
                    >
                      Keep post
                    </button>
                    <button
                      onClick={() => handleDeleteReportedPost(p.id)}
                      className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-md text-xs font-bold shadow-xs transition flex items-center gap-1.5"
                    >
                      <Trash2 size={14} />
                      Delete post
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
          <div className="mb-4"><h3 className="text-base font-bold text-slate-900">Live reports</h3><p className="text-xs text-slate-500">Live videos and profiles people reported.</p></div>
          {liveReports.length === 0 ? <p className="rounded-md bg-slate-50 p-6 text-center text-sm text-slate-500">No pending live or profile reports.</p> : <div className="space-y-3">{liveReports.map(report => <article key={report.id} className="flex flex-col gap-3 rounded-lg border border-amber-200 bg-amber-50/50 p-4 sm:flex-row sm:items-center"><div className="min-w-0 flex-1"><p className="text-sm font-bold text-slate-900">{report.streamId ? 'Reported live stream' : 'Reported profile'} · {report.targetUserId}</p><p className="mt-1 text-sm text-amber-800">Reason: {report.reason}</p><p className="mt-1 text-xs text-slate-500">Reported by {report.reporterId} · {new Date(report.createdAt).toLocaleString()}</p></div><div className="flex flex-wrap gap-2">{report.streamId && <button type="button" onClick={() => void handleEndReportedLive(report)} className="min-h-10 rounded-md bg-rose-600 px-3 text-xs font-bold text-white">End live</button>}<button type="button" onClick={() => void handleBanReportedUser(report)} className="min-h-10 rounded-md bg-[#1A1A1A] px-3 text-xs font-bold text-white">Block user</button><button type="button" onClick={() => void handleResolveLiveReport(report.id, 'dismissed')} className="min-h-10 rounded-md border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700">Dismiss</button></div></article>)}</div>}
        </section>
        </div>
      )}

      {/* TAB 4: LIVE EVENT STREAM */}
      {activeTab === 'welcome' && (
        <form onSubmit={handleSaveWelcome} className="max-w-3xl rounded-lg border border-slate-200 bg-white p-5 sm:p-7 shadow-sm space-y-5">
          <div><h2 className="text-lg font-bold text-slate-900">Welcome page</h2><p className="mt-1 text-sm text-slate-500">Edit the public sign-in screen content and background.</p></div>
          <label className="block text-sm font-semibold text-slate-700">Headline<input maxLength={90} value={welcomeConfig.welcomeTitle || ''} onChange={e => setWelcomeConfig(current => ({ ...current, welcomeTitle: e.target.value }))} className="mt-1.5 w-full rounded-md border border-slate-200 px-3 py-2.5 font-normal" placeholder="Welcome to EChat" /></label>
          <label className="block text-sm font-semibold text-slate-700">Welcome text<textarea maxLength={280} rows={3} value={welcomeConfig.welcomeSubtitle || ''} onChange={e => setWelcomeConfig(current => ({ ...current, welcomeSubtitle: e.target.value }))} className="mt-1.5 w-full rounded-md border border-slate-200 px-3 py-2.5 font-normal" placeholder="Connect with friends and share moments." /></label>
          <label className="block text-sm font-semibold text-slate-700">Background image URL<input value={welcomeConfig.welcomeBgImage || ''} onChange={e => setWelcomeConfig(current => ({ ...current, welcomeBgImage: e.target.value }))} className="mt-1.5 w-full rounded-md border border-slate-200 px-3 py-2.5 font-normal" placeholder="https://example.com/welcome-background.jpg" /></label>
          {welcomeConfig.welcomeBgImage && <img src={welcomeConfig.welcomeBgImage} alt="Welcome background preview" className="h-40 w-full rounded-md object-cover" />}
          <button disabled={isSavingWelcome} className="rounded-md bg-[#0B5C3F] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#094A33] disabled:opacity-60">{isSavingWelcome ? 'Saving…' : 'Save welcome page'}</button>
        </form>
      )}
      {activeTab === 'announce' && <AdminAnnouncements />}

      {activeTab === 'activity' && <AdminActivity />}
      {activeTab === 'liveAccess' && isDeveloper && <LiveAccessAdmin onPendingCount={setPendingLiveRequests} />}
      {activeTab === 'verification' && isDeveloper && (
        <section className="space-y-3">
          <div className="rounded-lg border border-[#DADDE1] bg-white p-4">
            <h2 className="text-lg font-bold text-[#1A1A1A]">Verification Management</h2>
            <p className="text-xs text-[#65676B]">Blue badge for people, Pages and Groups. Only the main admin can verify or remove it.</p>
            <div role="tablist" aria-label="Verification" className="mt-3 flex gap-1 rounded-lg bg-[#F0F2F5] p-1">
              {([['users', 'Users'], ['pages', 'Pages'], ['groups', 'Groups']] as const).map(([id, label]) => (
                <button key={id} type="button" role="tab" aria-selected={verifyTab === id} onClick={() => setVerifyTab(id)}
                  className={`h-9 flex-1 rounded-md text-sm font-semibold transition ${verifyTab === id ? 'bg-white text-[#0B5C3F]' : 'text-[#65676B] hover:text-[#1A1A1A]'}`}>{label}</button>
              ))}
            </div>
          </div>
          {verifyTab === 'users' && <VerificationRequestsAdmin />}
          {verifyTab !== 'users' && <div className="rounded-lg border border-[#DADDE1] bg-white p-3 sm:p-4"><PlaceVerificationAdmin key={verifyTab} kind={verifyTab} users={usersList} /></div>}
        </section>
      )}
      {activeTab === 'ai' && canSuperAdmin && <EchatAISettings />}
    </div>
  );
};
