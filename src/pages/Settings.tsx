import { EmailCard } from '../components/email/EmailCard';
import { Mail } from 'lucide-react';
import { PaymentSettings } from '../components/payments/PaymentSettings';
import { usePreferences } from '../context/PreferencesContext';
import { LANGUAGES, type LanguageName } from '../i18n/translations';
import React, { useState, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { openOrInstallMessenger } from '../components/OpenMessengerPrompt';
import { useChatInstalled } from '../services/chatInstall';
import { openMyVerification } from '../utils/verificationNav';
import { setChatSoundVolume } from '../utils/sounds';
import { listenBlockIds, unblockLiveUser } from '../services/liveDiscovery';
import { LowDataSettingsCard } from '../components/LowData';
import { PushNotificationsCard } from '../components/PushNotifications';
import { AppPermissionsCard } from '../components/AppPermissions';
import { ProfilePhotoEditor } from '../components/ProfilePhotoEditor';
import {
  MessageSquare,
  ShieldCheck,
  Settings as SettingsIcon,
  Shield,
  User as UserIcon,
  Moon,
  Sun,
  Globe,
  Trash2,
  Lock,
  Key,
  Camera,
  Check,
  AlertTriangle,
  UserX,
  PhoneCall,
  Eye,
  Smartphone, BadgeCheck, FileText, HardDrive, Volume2 } from 'lucide-react';
import { ConfirmIdentityDialog } from '../components/PlaceSettings';
import { echatAlert } from '../components/EchatDialog';
import { friendlyError } from '../services/friendlyError';
import { SoundsToggle } from '../components/SoundsToggle';
import { ChatSettingsSection } from '../components/chat/ChatSettingsSheets';
import { SecurityPrivacy } from '../components/security/SecurityPrivacy';

interface SettingsProps {
  onNavigateHome?: () => void;
}

export const Settings: React.FC<SettingsProps> = ({ onNavigateHome }) => {
  const { user, updateUser, updateCurrentUser, logout } = useAuth();
  const chatInstalled = useChatInstalled();
  const [activeTab, setActiveTab] = useState<'security' | 'privacy' | 'settings' | 'profile' | 'payments'>(() => (typeof window !== 'undefined' && window.location.hash === '#data-storage' ? 'settings' : typeof window !== 'undefined' && window.location.hash === '#payment-settings' ? 'payments' : typeof window !== 'undefined' && (window.location.hash === '#security' || new URLSearchParams(window.location.search).get('tab') === 'security') ? 'security' : typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('tab') === 'profile' ? 'profile' : 'privacy'));

  // Tab 1: Privacy State
  const [postVisibility, setPostVisibility] = useState<'public' | 'friends' | 'only_me'>('public');
  const [whoCanCallMe, setWhoCanCallMe] = useState<'everyone' | 'friends' | 'nobody'>('everyone');
  const [blockedUsers, setBlockedUsers] = useState<string[]>([]);
  const [liveBlockedUsers, setLiveBlockedUsers] = useState<string[]>([]);
  const [privacySaved, setPrivacySaved] = useState(false);

  // Tab 2: General Settings State
  const { theme, setTheme, language, setLanguage, t } = usePreferences();
  const [birthdayRemindersEnabled, setBirthdayRemindersEnabled] = useState<boolean>(() => {
    const saved = localStorage.getItem('echat_birthday_reminders');
    return saved !== null ? saved === 'true' : user?.birthdayReminderEnabled !== false;
  });
  const [reelsAutoplayEnabled, setReelsAutoplayEnabled] = useState<boolean>(() => { const saved = localStorage.getItem('reels_autoplay'); return saved !== null ? saved === 'true' : user?.reelsAutoplay !== false; });
  const [reelsWifiOnly, setReelsWifiOnly] = useState<boolean>(() => { const saved = localStorage.getItem('reels_wifi_only'); return saved !== null ? saved === 'true' : Boolean(user?.reelsWifiOnly); });
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    const saved = localStorage.getItem('echat_sound');
    return saved !== null ? saved === 'true' : true;
  });
  const [ringtone, setRingtone] = useState(() => localStorage.getItem('echat_ringtone') || 'classic');
  const [chatSoundEnabled, setChatSoundEnabled] = useState(() => localStorage.getItem('echat_chat_sound') !== 'false');
  const [chatSoundVolume, setChatSoundVolume] = useState(() => Number(localStorage.getItem('echat_chat_sound_volume') || '0.55'));
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState(false);

  // Tab 3: Profile State
  const [name, setName] = useState(user?.name || '');
  const [bio, setBio] = useState(user?.bio || '');
  const [location, setLocation] = useState(user?.location || '');
  const [work, setWork] = useState(user?.work || '');
  const [education, setEducation] = useState(user?.education || '');
  const [isUpdatingProfile, setIsUpdatingProfile] = useState(false);
  const [profileSuccessMsg, setProfileSuccessMsg] = useState('');

  // Password fields
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [passwordSuccess, setPasswordSuccess] = useState('');
  const [isChangingPassword, setIsChangingPassword] = useState(false);

  useEffect(() => {
    if (user) {
      const savedBirthdayPreference = localStorage.getItem('echat_birthday_reminders');
      setBirthdayRemindersEnabled(savedBirthdayPreference !== null ? savedBirthdayPreference === 'true' : user.birthdayReminderEnabled !== false);
      const savedAutoplay = localStorage.getItem('reels_autoplay');
      const savedWifiOnly = localStorage.getItem('reels_wifi_only');
      setReelsAutoplayEnabled(savedAutoplay !== null ? savedAutoplay === 'true' : user.reelsAutoplay !== false);
      setReelsWifiOnly(savedWifiOnly !== null ? savedWifiOnly === 'true' : Boolean(user.reelsWifiOnly));
      setBlockedUsers(user.blockedUsers || []);

      // Load custom privacy settings if saved
      if (user.privacySettings) {
        setPostVisibility(user.privacySettings.postVisibility || 'public');
        setWhoCanCallMe(user.privacySettings.whoCanCallMe || 'everyone');
      }
    }
  }, [user]);

  // Fill the text fields once per account, so saving a new photo never wipes what the person is typing.
  useEffect(() => {
    if (!user) return;
    setName(user.name || '');
    setBio(user.bio || '');
    setLocation(user.location || '');
    setWork(user.work || '');
    setEducation(user.education || '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id) { setLiveBlockedUsers([]); return; }
    return listenBlockIds(user.id, setLiveBlockedUsers, error => console.warn('[Settings] Could not load live blocks:', error.message));
  }, [user?.id]);

  // Save Privacy Settings
  const handleSavePrivacy = async () => {
    if (!user) return;
    try {
      const updated = await api.updateProfile(user.id, {
        privacySettings: {
          postVisibility,
          whoCanCallMe
        }
      });
      updateUser(updated);
      setPrivacySaved(true);
      setTimeout(() => setPrivacySaved(false), 3000);
    } catch (e: any) {
      echatAlert(friendlyError(e, 'Failed to save privacy settings'));
    }
  };

  // Save General Settings
  const handleSaveGeneralSettings = () => {
    localStorage.setItem('echat_sound', String(soundEnabled));
    localStorage.setItem('echat_ringtone', ringtone);
    localStorage.setItem('echat_chat_sound', String(chatSoundEnabled));
    localStorage.setItem('echat_chat_sound_volume', String(chatSoundVolume));
    setChatSoundVolume(chatSoundVolume);
    window.dispatchEvent(new Event('echat:chat-sound-settings'));
    setSettingsSaved(true);
    setTimeout(() => setSettingsSaved(false), 3000);
  };

  const handleBirthdayReminders = async () => {
    if (!user) return;
    const next = !birthdayRemindersEnabled;
    setBirthdayRemindersEnabled(next);
    localStorage.setItem('echat_birthday_reminders', String(next));
    try {
      const updated = await api.updateProfile(user.id, { birthdayReminderEnabled: next });
      updateUser(updated);
    } catch (error) {
      setBirthdayRemindersEnabled(!next);
      localStorage.setItem('echat_birthday_reminders', String(!next));
      echatAlert(friendlyError(error, 'Could not save birthday reminder preference'));
    }
  };

  const handleReelPreference = async (preference: 'autoplay' | 'wifi') => {
    if (!user) return;
    const nextAutoplay = preference === 'autoplay' ? !reelsAutoplayEnabled : reelsAutoplayEnabled;
    const nextWifiOnly = preference === 'wifi' ? !reelsWifiOnly : reelsWifiOnly;
    setReelsAutoplayEnabled(nextAutoplay);
    setReelsWifiOnly(nextWifiOnly);
    localStorage.setItem('reels_autoplay', String(nextAutoplay));
    localStorage.setItem('reels_wifi_only', String(nextWifiOnly));
    window.dispatchEvent(new Event('echat:reels-settings'));
    try {
      const updated = await api.updateProfile(user.id, { reelsAutoplay: nextAutoplay, reelsWifiOnly: nextWifiOnly });
      updateUser(updated);
    } catch (error) {
      setReelsAutoplayEnabled(!nextAutoplay);
      setReelsWifiOnly(!nextWifiOnly);
      localStorage.setItem('reels_autoplay', String(!nextAutoplay));
      localStorage.setItem('reels_wifi_only', String(!nextWifiOnly));
      window.dispatchEvent(new Event('echat:reels-settings'));
      echatAlert(friendlyError(error, 'Could not save Reel settings'));
    }
  };

  // Unblock user
  const handleUnblockUser = async (targetId: string) => {
    if (!user) return;
    const nextBlocked = blockedUsers.filter(id => id !== targetId);
    setBlockedUsers(nextBlocked);
    try {
      const updated = await api.updateProfile(user.id, {
        blockedUsers: nextBlocked
      });
      updateUser(updated);
    } catch (e) {
      console.error(e);
    }
  };

  // Save Profile Details
  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setIsUpdatingProfile(true);
    setProfileSuccessMsg('');
    try {
      // Saves to the profile (Firestore + server) and tells every screen at once, so the new name
      // shows on all posts, comments, stories and chats instantly.
      await updateCurrentUser({
        name: name.trim(),
        bio: bio.trim(),
        location: location.trim(),
        work: work.trim(),
        education: education.trim()
      });
      setProfileSuccessMsg('Profile updated successfully!');
      setTimeout(() => setProfileSuccessMsg(''), 3000);
    } catch (e: any) {
      echatAlert(friendlyError(e, 'Failed to update profile'));
    } finally {
      setIsUpdatingProfile(false);
    }
  };

  // Change Password
  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError('');
    setPasswordSuccess('');

    if (!newPassword || newPassword.length < 6) {
      setPasswordError('New password must be at least 6 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('New passwords do not match.');
      return;
    }

    if (!user) return;
    setIsChangingPassword(true);
    try {
      await api.changePassword(user.id, {
        currentPassword,
        newPassword
      });
      setPasswordSuccess('Password changed successfully! Keep it safe.');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setTimeout(() => setPasswordSuccess(''), 4000);
    } catch (e: any) {
      setPasswordError(friendlyError(e, 'Failed to update password'));
    } finally {
      setIsChangingPassword(false);
    }
  };

  // Delete Account
  const [confirmDelete, setConfirmDelete] = useState(false);
  const handleDeleteAccount = async () => {
    if (!user) return;
    setIsDeletingAccount(true);
    try {
      await api.deleteAccount(user.id);
      await logout();
      window.location.replace('/home');
    } catch (e: any) {
      echatAlert(friendlyError(e, 'Failed to delete account'));
      setIsDeletingAccount(false);
      setShowDeleteModal(false);
    }
  };

  return (
    <div className="pb-16 md:grid md:grid-cols-[250px_minmax(0,1fr)] md:items-start md:gap-4">
      {/* Computer: Facebook-style settings menu on the left */}
      <nav aria-label="Settings menu" className="sticky top-20 hidden rounded-lg bg-white p-2 shadow-[0_1px_2px_rgba(0,0,0,0.12)] md:block">
        <p className="px-2 pb-2 pt-1 text-xl font-bold text-[#1A1A1A]">Settings</p>
        {([
          ['security', <ShieldCheck size={19} />, 'Security & Privacy', undefined],
          ['privacy', <Shield size={19} />, 'Privacy', undefined],
          ['settings', <SettingsIcon size={19} />, 'Preferences', undefined],
          ['profile', <UserIcon size={19} />, 'Edit profile', undefined],
          ['profile', <Mail size={19} />, 'Account email', 'account-email'],
          ['payments', <Smartphone size={19} />, 'Payment Settings', undefined],
          ['settings', <MessageSquare size={19} />, 'Chats', 'chat-settings'],
          ['settings', <HardDrive size={19} />, 'Data & storage', 'data-storage'],
          ['settings', <Volume2 size={19} />, 'Sounds', 'sounds'],
          ['settings', <Smartphone size={19} />, 'App permissions', 'app-permissions']
        ] as const).map(([tab, icon, label, anchor]) => {
          const active = activeTab === tab && !anchor;
          return (
            <button key={label} type="button" onClick={() => { setActiveTab(tab); if (anchor) window.setTimeout(() => document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80); else window.scrollTo({ top: 0, behavior: 'smooth' }); }}
              aria-current={active ? 'page' : undefined}
              className={`flex min-h-11 w-full items-center gap-3 rounded-md px-2 text-left text-[15px] ${active ? 'bg-[#E7F1EC] font-semibold text-[#0B5C3F]' : 'font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]'}`}>
              <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-full ${active ? 'bg-[#0B5C3F] text-white' : 'bg-[#E4E6EB] text-[#1A1A1A]'}`}>{icon}</span>{label}
            </button>
          );
        })}
        <div className="my-2 border-t border-[#E4E6EB]" />
        <button type="button" onClick={openMyVerification} className="flex min-h-11 w-full items-center gap-3 rounded-md px-2 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#E4E6EB]"><BadgeCheck size={19} /></span>My verification</button>
        <a href="/privacy" className="flex min-h-11 w-full items-center gap-3 rounded-md px-2 text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#E4E6EB]"><Lock size={19} /></span>Privacy policy</a>
        <a href="/terms" className="flex min-h-11 w-full items-center gap-3 rounded-md px-2 text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#E4E6EB]"><FileText size={19} /></span>Terms</a>
      </nav>

      <div className="min-w-0 space-y-6">
      {/* Security & Privacy: its own page (back arrow + title), nothing else of Settings around it. */}
      {activeTab === 'security' ? <SecurityPrivacy onBack={() => { setActiveTab('privacy'); window.scrollTo({ top: 0 }); }} /> : <>
      {/* Settings Header */}
      <div className="bg-white rounded-lg p-6 border border-[#DADDE1]">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-md bg-[#E7F1EC] text-[#0B5C3F] flex items-center justify-center font-bold">
            <SettingsIcon size={22} />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">Settings & Privacy</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Control your visibility, appearance, security, and account preferences
            </p>
          </div>
        </div>

        {/* Navigation Tabs (phones; computers use the menu on the left) */}
        <div className="flex gap-2 mt-6 overflow-x-auto border-b border-slate-100 pb-1 [scrollbar-width:none] md:hidden">
          <button
            onClick={() => setActiveTab('security')}
            className="shrink-0 px-4 py-2 rounded-md text-xs sm:text-sm font-bold flex items-center gap-2 transition cursor-pointer text-slate-600 hover:bg-slate-100"
          >
            <ShieldCheck size={16} />
            Security
          </button>

          <button
            onClick={() => setActiveTab('privacy')}
            className={`px-4 py-2 rounded-md text-xs sm:text-sm font-bold flex items-center gap-2 transition cursor-pointer ${
              activeTab === 'privacy'
                ? 'bg-[#0B5C3F] text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Shield size={16} />
            Privacy
          </button>

          <button
            onClick={() => setActiveTab('settings')}
            className={`px-4 py-2 rounded-md text-xs sm:text-sm font-bold flex items-center gap-2 transition cursor-pointer ${
              activeTab === 'settings'
                ? 'bg-[#0B5C3F] text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <SettingsIcon size={16} />
            Preferences
          </button>

          <button
            onClick={() => setActiveTab('profile')}
            className={`px-4 py-2 rounded-md text-xs sm:text-sm font-bold flex items-center gap-2 transition cursor-pointer ${
              activeTab === 'profile'
                ? 'bg-[#0B5C3F] text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <UserIcon size={16} />
            Edit Profile
          </button>
        </div>
      </div>

      {/* Payment Settings (phones: card; computers: left menu) */}
      <button type="button" onClick={() => { setActiveTab('payments'); window.setTimeout(() => document.getElementById('payment-settings')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80); }} className="flex w-full items-center gap-3 rounded-lg border border-[#DADDE1] bg-white p-4 text-left hover:bg-slate-50 md:hidden">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-lg bg-[#E7F1EC] text-[#0B5C3F]"><Smartphone size={24} /></span>
        <span className="min-w-0 flex-1"><span className="block text-sm font-bold text-slate-900">Payment Settings</span><span className="block text-xs text-slate-500">Orange Money number for buyers and withdrawals</span></span>
        <span className="shrink-0 rounded-md bg-[#0B5C3F] px-3.5 py-2 text-xs font-bold text-white">Open</span>
      </button>
      {activeTab === 'payments' && <div id="payment-settings"><PaymentSettings /></div>}

      {/* Paid blue tick */}
      <button type="button" onClick={openMyVerification} className="flex w-full items-center gap-3 rounded-lg border border-[#DADDE1] bg-white p-4 text-left hover:bg-slate-50">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-lg bg-[#E7F1EC] text-[#0B5C3F]"><BadgeCheck size={24} /></span>
        <span className="min-w-0 flex-1"><span className="block text-sm font-bold text-slate-900">My Verification</span><span className="block text-xs text-slate-500">Blue tick status, expiry date and renew (Le 150/month)</span></span>
        <span className="shrink-0 rounded-md bg-[#0B5C3F] px-3.5 py-2 text-xs font-bold text-white">Open</span>
      </button>

      {/* Echat Chat (separate chat app, same account): "Get" only where it is not installed on this device */}
      <div className="flex items-center gap-3 rounded-lg border border-[#DADDE1] bg-white p-4" data-testid="settings-echat-chat" data-installed={chatInstalled ? 'yes' : 'no'}>
        <img src="/chat/icon-192.png" alt="" className="h-12 w-12 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-slate-900">{chatInstalled ? 'Echat Chat' : 'Get Echat Chat'}</p>
          <p className="text-xs text-slate-500">{chatInstalled ? 'Installed on this device. Same account, same chats.' : 'Faster, low-data chats and calls. Same account, same chats.'}</p>
        </div>
        <button type="button" onClick={openOrInstallMessenger} className="shrink-0 rounded-md bg-[#0B5C3F] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#094A33]">{chatInstalled ? 'Open Echat Chat' : 'Get Echat Chat'}</button>
      </div>

      {/* TAB 1: PRIVACY */}
      {activeTab === 'privacy' && (
        <div className="bg-white rounded-lg p-6 border border-[#DADDE1] space-y-6">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Eye size={18} className="text-[#0B5C3F]" />
              Audience & Visibility
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Choose who can see your content and reach out to you on Echat
            </p>
          </div>

          <div className="space-y-4 max-w-xl">
            {/* Who can see posts */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                Who can see your posts?
              </label>
              <select
                value={postVisibility}
                onChange={(e: any) => setPostVisibility(e.target.value)}
                className="w-full text-sm p-3 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30"
              >
                <option value="public">Public (Everyone on Echat)</option>
                <option value="friends">Friends Only</option>
                <option value="only_me">Only Me (Private archive)</option>
              </select>
            </div>

            {/* Who can call me */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                Who can call you with Live Video & Audio?
              </label>
              <select
                value={whoCanCallMe}
                onChange={(e: any) => setWhoCanCallMe(e.target.value)}
                className="w-full text-sm p-3 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30"
              >
                <option value="everyone">Everyone on Echat</option>
                <option value="friends">Friends Only (Recommended)</option>
                <option value="nobody">Nobody (Mute all incoming calls)</option>
              </select>
            </div>

            {/* 2-step login (real) lives in Security & Privacy. */}
            <button type="button" onClick={() => setActiveTab('security')} className="flex w-full items-center justify-between border-t border-slate-100 pt-4 text-left">
              <span>
                <span className="flex items-center gap-2 text-sm font-bold text-slate-900"><ShieldCheck size={16} className="text-[#65676B]" />Two-step login, password and devices</span>
                <span className="mt-0.5 block text-xs text-slate-500">Open Security &amp; Privacy</span>
              </span>
              <span className="text-sm font-semibold text-[#0B5C3F]">Open</span>
            </button>

            {/* Blocked Users List */}
            <div className="pt-4 border-t border-slate-100">
              <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2 mb-2">
                <UserX size={16} className="text-red-500" />
                Blocked Users ({blockedUsers.length})
              </h4>
              <p className="text-xs text-slate-500 mb-3">
                Blocked people cannot call you, send you messages, or view your stories and feed.
              </p>

              {blockedUsers.length === 0 ? (
                <div className="p-4 bg-slate-50 rounded-md text-center text-xs text-slate-400">
                  You haven't blocked anyone.
                </div>
              ) : (
                <div className="space-y-2">
                  {blockedUsers.map(id => (
                    <div key={id} className="flex items-center justify-between p-2.5 bg-slate-50 rounded-md text-xs">
                      <span className="font-semibold text-slate-700">User ID: {id}</span>
                      <button
                        onClick={() => handleUnblockUser(id)}
                        className="text-xs font-bold text-red-600 hover:text-red-700 cursor-pointer"
                      >
                        Unblock
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="pt-4 border-t border-slate-100">
              <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2 mb-2"><UserX size={16} className="text-rose-600"/>Live safety blocks ({liveBlockedUsers.length})</h4>
              <p className="mb-3 text-xs text-slate-500">People you block here cannot follow you, view your live broadcasts, or chat in them.</p>
              {liveBlockedUsers.length ? <div className="space-y-2">{liveBlockedUsers.map(id => <div key={id} className="flex items-center justify-between gap-3 rounded-md bg-slate-50 p-3 text-xs"><span className="truncate font-semibold text-slate-700">User ID: {id}</span><button type="button" onClick={() => user && void unblockLiveUser(user.id, id)} className="shrink-0 font-bold text-[#0B5C3F] hover:text-[#1A1A1A]">Unblock</button></div>)}</div> : <p className="rounded-md bg-slate-50 p-4 text-center text-xs text-slate-400">No live safety blocks.</p>}
            </div>

            <div className="pt-4 flex items-center gap-3">
              <button
                onClick={handleSavePrivacy}
                className="px-5 py-2.5 bg-[#0B5C3F] text-white rounded-md text-sm font-bold hover:bg-[#094A33] transition cursor-pointer"
              >
                Save Privacy Settings
              </button>
              {privacySaved && (
                <span className="text-xs font-bold text-[#0B5C3F] flex items-center gap-1">
                  <Check size={14} /> Saved!
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: GENERAL PREFERENCES & SETTINGS */}
      {activeTab === 'settings' && (
        <div className="bg-white rounded-lg p-6 border border-[#DADDE1] space-y-6">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <SettingsIcon size={18} className="text-[#0B5C3F]" />
              {t('general_preferences')}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Customize language, theme, and notifications
            </p>
          </div>

          <div className="space-y-6 max-w-xl">
            {/* Dark / Light Mode */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
                {t('appearance_theme')}
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {([
                  ['light', t('light_theme'), t('light_theme_hint'), <Sun key="s" size={20} className="text-amber-500" />],
                  ['dark', t('dark_theme'), t('dark_theme_hint'), <Moon key="m" size={20} className="text-[#65676B]" />],
                  ['system', t('system_theme'), t('system_theme_hint'), <SettingsIcon key="d" size={20} className="text-slate-500" />]
                ] as const).map(([value, title, hint, icon]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setTheme(value)}
                    aria-pressed={theme === value}
                    className={`p-3.5 rounded-md border flex items-center gap-3 cursor-pointer transition ${
                      theme === value
                        ? 'border-[#0B5C3F] bg-[#E7F1EC] text-[#0B5C3F]'
                        : 'border-[#DADDE1] hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    {icon}
                    <div className="text-left">
                      <div className="text-xs font-bold">{title}</div>
                      <div className="text-[10px] text-slate-500">{hint}</div>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {/* Language Selector */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
                <Globe size={14} className="text-[#0B5C3F]" />
                {t('language')}
              </label>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value as LanguageName)}
                className="w-full text-sm p-3 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30"
              >
                {(Object.keys(LANGUAGES) as LanguageName[]).map(name => (
                  <option key={name} value={name}>{LANGUAGES[name].label}</option>
                ))}
              </select>
            </div>

            {/* Chats: the same settings as a chat's 3-dot menu, saved on the account */}
            {user && <div id="chat-settings" className="space-y-1 pt-4 border-t border-slate-100">
              <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider">Chats</h3>
              <ChatSettingsSection uid={user.id} />
            </div>}

            {/* Data & Storage */}
            <div id="data-storage" className="space-y-3 pt-4 border-t border-slate-100">
              <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider">Data &amp; Storage</h3>
              <LowDataSettingsCard />
            </div>

            {/* eChat sounds (Like pop, post chime, new message chime) */}
            <div id="sounds" className="space-y-3 pt-4 border-t border-slate-100">
              <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider">Sounds</h3>
              <SoundsToggle />
            </div>

            {/* App permissions: what is on / off, turn on again */}
            <div id="app-permissions" className="space-y-3 pt-4 border-t border-slate-100">
              <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider">App permissions</h3>
              <AppPermissionsCard />
            </div>

            {/* Notifications Toggle */}
            <div className="space-y-3 pt-4 border-t border-slate-100">
              <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                {t('notifications_audio')}
              </h3>

              <PushNotificationsCard />

              <div className="flex items-center justify-between gap-4 rounded-md border border-[#DADDE1] p-3">
                <div><div className="text-sm font-bold text-slate-900">Birthday Reminders</div><div className="text-xs text-slate-500">Notify me about friends’ birthdays.</div></div>
                <button type="button" role="switch" aria-checked={birthdayRemindersEnabled} aria-label="Notify me about friends’ birthdays" onClick={handleBirthdayReminders} className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors ${birthdayRemindersEnabled ? 'bg-[#0B5C3F]' : 'bg-slate-300'}`}><span className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${birthdayRemindersEnabled ? 'translate-x-5' : 'translate-x-0'}`} /></button>
              </div>

              <div className="space-y-3 rounded-md border border-[#DADDE1] p-4">
                <div><div className="text-sm font-bold text-slate-900">Reels</div><div className="text-xs text-slate-500">Control video autoplay and mobile data use.</div></div>
                <PreferenceToggle label="Autoplay Reels" description="Play the visible Reel automatically." checked={reelsAutoplayEnabled} onChange={() => void handleReelPreference('autoplay')} />
                <PreferenceToggle label="Data Saver: Wi-Fi only" description="Only autoplay when connected to Wi-Fi." checked={reelsWifiOnly} onChange={() => void handleReelPreference('wifi')} />
              </div>

              <div className="rounded-md border border-[#DADDE1] p-4">
                <div className="flex items-center justify-between gap-3">
                  <div><div className="text-sm font-bold text-slate-900">Message and typing sounds</div><div className="text-xs text-slate-500">Play quiet sounds for sent, received, and typing activity.</div></div>
                  <button type="button" aria-label="Toggle chat sounds" onClick={() => setChatSoundEnabled(value => !value)} className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors ${chatSoundEnabled ? 'bg-[#0B5C3F]' : 'bg-slate-300'}`}><span className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${chatSoundEnabled ? 'translate-x-5' : 'translate-x-0'}`} /></button>
                </div>
                <label className="mt-3 flex items-center gap-3 text-xs font-semibold text-slate-600">Volume <input aria-label="Message sound volume" type="range" min="0" max="100" value={Math.round(chatSoundVolume * 100)} onChange={event => setChatSoundVolume(Number(event.target.value) / 100)} className="flex-1" /><span>{Math.round(chatSoundVolume * 100)}%</span></label>
              </div>

              <div className="flex items-center justify-between gap-4 py-1">
                <div>
                  <div className="text-sm font-bold text-slate-900">Call ringtone</div>
                  <div className="text-xs text-slate-500">Choose the sound used for incoming calls.</div>
                </div>
                <select value={ringtone} onChange={e => setRingtone(e.target.value)} className="rounded-md border border-[#DADDE1] bg-white px-3 py-2 text-sm text-slate-700">
                  <option value="classic">Classic</option>
                  <option value="chime">Chime</option>
                  <option value="digital">Digital</option>
                  <option value="gentle">Gentle</option>
                </select>
              </div>

              <div className="flex items-center justify-between py-1">
                <div>
                  <div className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    <PhoneCall size={16} className="text-[#0B5C3F]" />
                    Incoming Call Ringing Sound
                  </div>
                  <div className="text-xs text-slate-500">Play ringing audio on incoming WebRTC video and voice calls.</div>
                </div>
                <button
                  type="button"
                  onClick={() => setSoundEnabled(!soundEnabled)}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out ${
                    soundEnabled ? 'bg-[#0B5C3F]' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                      soundEnabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>

            <div className="pt-2 flex items-center gap-3">
              <button
                onClick={handleSaveGeneralSettings}
                className="px-5 py-2.5 bg-[#0B5C3F] text-white rounded-md text-sm font-bold hover:bg-[#094A33] transition cursor-pointer"
              >
                Save Preferences
              </button>
              {settingsSaved && (
                <span className="text-xs font-bold text-[#0B5C3F] flex items-center gap-1">
                  <Check size={14} /> Preferences Saved!
                </span>
              )}
            </div>

            {/* Danger Zone: Delete Account */}
            <div className="pt-6 border-t border-red-100">
              <div className="bg-red-50 rounded-lg p-4 border border-red-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h4 className="text-sm font-bold text-red-900 flex items-center gap-2">
                    <AlertTriangle size={16} className="text-red-600" />
                    Delete Account
                  </h4>
                  <p className="text-xs text-red-700 mt-0.5">
                    Permanently delete your profile, posts, stories, reels and listings. This cannot be undone.
                  </p>
                </div>
                <button
                  onClick={() => setShowDeleteModal(true)}
                  className="px-4 py-2 bg-red-600 text-white rounded-md text-xs font-bold hover:bg-red-700 transition cursor-pointer shrink-0"
                >
                  Delete Account
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: EDIT PROFILE */}
      {activeTab === 'profile' && (
        <div className="bg-white rounded-lg p-6 border border-[#DADDE1] space-y-6">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <UserIcon size={18} className="text-[#0B5C3F]" />
              Edit Profile Information
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Update your profile picture, cover photo, bio and password
            </p>
          </div>

          <div className="max-w-xl">
            <ProfilePhotoEditor />
          </div>

          <form onSubmit={handleSaveProfile} className="space-y-4 max-w-xl">
            {/* Name */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Display Name *
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full text-sm p-3 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30"
              />
            </div>

            {/* Email: status from the server, add / verify / change */}
            <EmailCard />

            {/* Bio */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Bio
              </label>
              <textarea
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                rows={3}
                placeholder="Write a few words about yourself..."
                className="w-full text-sm p-3 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30 resize-none"
              />
            </div>

            {/* Location & Work */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Location
                </label>
                <input
                  type="text"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="e.g. Freetown, SL"
                  className="w-full text-sm p-3 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Work / Profession
                </label>
                <input
                  type="text"
                  value={work}
                  onChange={(e) => setWork(e.target.value)}
                  placeholder="e.g. Full Stack Developer"
                  className="w-full text-sm p-3 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30"
                />
              </div>
            </div>

            <div className="pt-2 flex items-center gap-3">
              <button
                type="submit"
                disabled={isUpdatingProfile}
                className="px-5 py-2.5 bg-[#0B5C3F] text-white rounded-md text-sm font-bold hover:bg-[#094A33] transition cursor-pointer disabled:opacity-50"
              >
                {isUpdatingProfile ? 'Saving...' : 'Save Profile Changes'}
              </button>
              {profileSuccessMsg && (
                <span className="text-xs font-bold text-[#0B5C3F] flex items-center gap-1">
                  <Check size={14} /> {profileSuccessMsg}
                </span>
              )}
            </div>
          </form>

          {/* CHANGE PASSWORD SECTION */}
          <div className="pt-6 border-t border-slate-100 max-w-xl">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2 mb-1">
              <Lock size={16} className="text-[#0B5C3F]" />
              Change Password
            </h3>
            <p className="text-xs text-slate-500 mb-4">
              Enter your current password and choose a secure new one.
            </p>

            <form onSubmit={handleChangePassword} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Current Password
                </label>
                <input
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full text-sm p-3 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    New Password
                  </label>
                  <input
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Min 6 characters"
                    className="w-full text-sm p-3 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Confirm New Password
                  </label>
                  <input
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Repeat new password"
                    className="w-full text-sm p-3 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30"
                  />
                </div>
              </div>

              {passwordError && (
                <div className="p-3 bg-red-50 text-red-700 text-xs font-semibold rounded-md border border-red-200">
                  {passwordError}
                </div>
              )}

              {passwordSuccess && (
                <div className="p-3 bg-[#E7F1EC] text-[#0B5C3F] text-xs font-semibold rounded-md border border-[#DADDE1] flex items-center gap-2">
                  <Check size={16} />
                  {passwordSuccess}
                </div>
              )}

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={isChangingPassword || !newPassword}
                  className="px-5 py-2.5 bg-slate-900 text-white rounded-md text-sm font-bold hover:bg-slate-800 transition cursor-pointer disabled:opacity-50"
                >
                  {isChangingPassword ? 'Updating Password...' : 'Update Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* PRIVACY POLICY + TERMS (always visible, every tab) */}
      <nav aria-label="eChat policies" className="overflow-hidden rounded-lg border border-[#DADDE1] bg-white">
        <a href="/privacy" className="flex min-h-[52px] items-center gap-3 px-4 text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5]">
          <Shield size={18} className="text-[#0B5C3F]" />
          <span className="flex-1">Privacy Policy</span>
          <span aria-hidden="true" className="text-[#65676B]">›</span>
        </a>
        <a href="/terms" className="flex min-h-[52px] items-center gap-3 border-t border-[#E4E6EB] px-4 text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5]">
          <FileText size={18} className="text-[#0B5C3F]" />
          <span className="flex-1">Terms of Service</span>
          <span aria-hidden="true" className="text-[#65676B]">›</span>
        </a>
      </nav>

      {confirmDelete && <ConfirmIdentityDialog action="delete your account" onCancel={() => setConfirmDelete(false)} onConfirmed={() => { setConfirmDelete(false); void handleDeleteAccount(); }} />}

      {/* CONFIRM DELETE MODAL */}
      {showDeleteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-lg max-w-md w-full p-6 border border-[#DADDE1] space-y-4">
            <div className="flex items-center gap-3 text-red-600">
              <div className="w-10 h-10 rounded-full bg-red-100 flex items-center justify-center">
                <AlertTriangle size={22} />
              </div>
              <h3 className="text-lg font-bold text-slate-900">Permanently Delete Account?</h3>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Are you sure you want to delete your Echat account? Your profile, posts, stories, reels and listings will be removed and you will not be able to log in again. Messages you already sent stay in other people's chats.
            </p>

            <div className="pt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowDeleteModal(false)}
                className="px-4 py-2 rounded-md text-sm font-semibold text-slate-600 hover:bg-slate-100 transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeletingAccount}
                onClick={() => { setShowDeleteModal(false); setConfirmDelete(true); }}
                className="px-5 py-2 rounded-md text-sm font-bold bg-red-600 text-white hover:bg-red-700 transition disabled:opacity-50 cursor-pointer"
              >
                {isDeletingAccount ? 'Deleting...' : 'Yes, Delete My Account'}
              </button>
            </div>
          </div>
        </div>
      )}
      </>}
      </div>
    </div>
  );
};

const PreferenceToggle: React.FC<{ label: string; description: string; checked: boolean; onChange: () => void }> = ({ label, description, checked, onChange }) => <div className="flex items-center justify-between gap-4">
  <div><div className="text-sm font-semibold text-slate-800">{label}</div><div className="text-xs text-slate-500">{description}</div></div>
  <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={onChange} className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors ${checked ? 'bg-[#0B5C3F]' : 'bg-slate-300'}`}><span className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${checked ? 'translate-x-5' : 'translate-x-0'}`} /></button>
</div>;
