import { useState, useMemo, useEffect } from "react";
import { withRetry } from '../services/retry';
import { Search, MapPin, Clock, Briefcase, Plus, Pencil, Trash2, X, ArrowLeft, Banknote, Building2, Bookmark, BookmarkCheck, Share2, Loader2 } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { api } from "../services/api";
import type { JobItem, JobType } from "../types";
import { ListingImage, ListingPhotoPicker, canManageListing, timeAgo, type PhotoSelection } from "../components/ListingPhoto";
import { APPLY_SECONDARY, ApplyActionsCard, ApplyMethodField, encodeApply, splitApply, validateApply, type ApplyMethod } from "../components/ApplyActions";
import { echatConfirm, echatAlert } from '../components/EchatDialog';
import { friendlyError } from '../services/friendlyError';
/** A repeat after a lost answer finds it already gone: that counts as done. */
const goneAlready = (error: unknown) => (error as { status?: number })?.status === 404;

const JOB_TYPES: JobType[] = ["Full-time", "Part-time", "Remote", "Contract"];
const COMMON_LOCATIONS = ["Freetown", "Bo", "Kenema", "Makeni", "Koidu", "Remote"];

type JobForm = { title: string; company: string; location: string; type: JobType; salary: string; description: string; applyMethod: ApplyMethod; applyValue: string };
const emptyForm: JobForm = { title: "", company: "", location: "Freetown", type: "Full-time", salary: "", description: "", applyMethod: "website", applyValue: "" };

const SAVED_JOBS_KEY = "echat_saved_jobs";
const readSavedJobs = (): string[] => {
  try { const value = JSON.parse(localStorage.getItem(SAVED_JOBS_KEY) || "[]"); return Array.isArray(value) ? value.filter(id => typeof id === "string") : []; }
  catch { return []; }
};
const jobIdFromUrl = () => {
  try { return new URLSearchParams(window.location.search).get("job"); } catch { return null; }
};
const noPhoto: PhotoSelection = { file: null, removed: false };

export default function Jobs() {
  const { user } = useAuth();
  const [jobs, setJobs] = useState<JobItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [locationFilter, setLocationFilter] = useState("All");
  const [typeFilter, setTypeFilter] = useState("All");
  const [search, setSearch] = useState("");
  const [selectedJobId, setSelectedJobIdState] = useState<string | null>(jobIdFromUrl);
  const [savedJobs, setSavedJobs] = useState<string[]>(readSavedJobs);
  const [shareNotice, setShareNotice] = useState("");

  /** Keeps ?job=<id> in the address bar so a job can be shared and reopened. */
  const setSelectedJobId = (id: string | null) => {
    setSelectedJobIdState(id);
    setShareNotice("");
    try {
      const url = new URL(window.location.href);
      if (id) url.searchParams.set("job", id); else url.searchParams.delete("job");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}`);
    } catch { /* ignore */ }
  };

  const toggleSaved = (id: string) => {
    setSavedJobs(prev => {
      const next = prev.includes(id) ? prev.filter(item => item !== id) : [id, ...prev];
      try { localStorage.setItem(SAVED_JOBS_KEY, JSON.stringify(next)); } catch { /* private mode */ }
      return next;
    });
  };

  const shareJob = async (job: JobItem) => {
    const url = `${window.location.origin}/jobs?job=${encodeURIComponent(job.id)}`;
    try {
      if (navigator.share && window.matchMedia("(pointer: coarse)").matches) {
        await navigator.share({ title: job.title, text: `${job.title} at ${job.company} on Echat`, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      setShareNotice("Link copied");
    } catch (error) {
      if ((error as DOMException)?.name !== "AbortError") setShareNotice("Could not share this job");
    }
  };

  const [showForm, setShowForm] = useState(false);
  const [editingJob, setEditingJob] = useState<JobItem | null>(null);
  const [form, setForm] = useState<JobForm>(emptyForm);
  const [photo, setPhoto] = useState<PhotoSelection>(noPhoto);
  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState("");

  const loadJobs = async () => {
    setIsLoading(true);
    setLoadError("");
    try {
      setJobs(await api.getJobs());
    } catch (e) {
      setLoadError(friendlyError(e, "Could not load jobs."));
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => { void loadJobs(); }, []);

  const locations = useMemo(() => {
    const all = new Set(COMMON_LOCATIONS);
    jobs.forEach(j => j.location && all.add(j.location));
    return Array.from(all);
  }, [jobs]);

  const filtered = useMemo(() => jobs.filter(j => {
    const q = search.trim().toLowerCase();
    const matchSearch = !q || `${j.title} ${j.company} ${j.description} ${j.location}`.toLowerCase().includes(q);
    const matchLoc = locationFilter === "All" || j.location === locationFilter;
    const matchType = typeFilter === "All" || j.type === typeFilter;
    return matchSearch && matchLoc && matchType;
  }), [jobs, search, locationFilter, typeFilter]);

  const openCreate = () => {
    setEditingJob(null);
    setForm(emptyForm);
    setPhoto(noPhoto);
    setFormError("");
    setShowForm(true);
  };

  const openEdit = (job: JobItem) => {
    setEditingJob(job);
    const apply = splitApply(job.contactInfo, "job");
    setForm({ title: job.title, company: job.company, location: job.location, type: job.type, salary: job.salary, description: job.description, applyMethod: apply.method, applyValue: apply.value });
    setPhoto(noPhoto);
    setFormError("");
    setShowForm(true);
  };

  const handleDelete = async (job: JobItem) => {
    if (!(await echatConfirm({ title: 'Delete job?', message: `"${job.title}" will be removed.`, confirmLabel: 'Delete', danger: true }))) return;
    try {
      // Tried again quietly on a blip; "not found" on a repeat means the first try already deleted it.
      await withRetry(() => api.deleteJob(job.id), { feature: 'main-jobs', op: 'delete' }).catch(error => { if (!goneAlready(error)) throw error; });
      setJobs(prev => prev.filter(j => j.id !== job.id));
      if (selectedJobId === job.id) setSelectedJobId(null);
    } catch (e) {
      echatAlert(friendlyError(e, "Could not delete job."));
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim() || !form.company.trim()) { setFormError("Job title and company are required."); return; }
    const applyError = validateApply(form.applyMethod, form.applyValue);
    if (applyError) { setFormError(applyError); return; }
    setIsSaving(true);
    setFormError("");
    try {
      const { applyMethod, applyValue, ...rest } = form;
      const input = { fields: { ...rest, contactInfo: encodeApply(applyMethod, applyValue) }, image: photo.file, removeImage: photo.removed };
      if (editingJob) {
        const updated = await api.updateJob(editingJob.id, input);
        setJobs(prev => prev.map(j => j.id === updated.id ? updated : j));
      } else {
        const created = await api.createJob(input);
        setJobs(prev => [created, ...prev]);
      }
      setShowForm(false);
      setEditingJob(null);
    } catch (err) {
      setFormError(friendlyError(err, "Could not save job."));
    } finally {
      setIsSaving(false);
    }
  };

  const activeJob = jobs.find(j => j.id === selectedJobId);

  const ownerActions = (job: JobItem) => canManageListing(user, job.ownerId) && (
    <>
      <button onClick={(e) => { e.stopPropagation(); openEdit(job); }} className="px-3 py-1.5 rounded-md bg-[#E4E6EB] hover:bg-[#D8DADF] text-[#1A1A1A] text-sm font-semibold flex items-center gap-1"><Pencil size={14} /> Edit</button>
      <button onClick={(e) => { e.stopPropagation(); void handleDelete(job); }} className="px-3 py-1.5 rounded-md bg-[#E4E6EB] hover:bg-red-50 text-[#E41E3F] text-sm font-semibold flex items-center gap-1"><Trash2 size={14} /> Delete</button>
    </>
  );

  return (
    <div className="ec-human max-w-3xl mx-auto pb-16">
      {activeJob ? (
        // JOB DETAILS
        <div className="space-y-3">
          <button onClick={() => setSelectedJobId(null)} className="inline-flex min-h-10 items-center gap-2 px-3 bg-white rounded-md border border-[#DADDE1] text-sm font-semibold text-[#1A1A1A]"><ArrowLeft size={16} /> Back to jobs</button>
          <div className="bg-white rounded-lg border border-[#DADDE1] overflow-hidden">
            {activeJob.image && <ListingImage src={activeJob.image} name={activeJob.company} className="w-full h-56 sm:h-72" />}
            <div className="p-4 sm:p-5">
              <div className="flex gap-3 items-start">
                {!activeJob.image && <ListingImage name={activeJob.company} className="w-16 h-16 rounded-lg" letterClassName="text-2xl" />}
                <div className="min-w-0">
                  <h1 className="text-2xl font-bold text-[#1A1A1A] break-words">{activeJob.title}</h1>
                  <p className="text-[#65676B] flex items-center gap-1"><Building2 size={15} /> {activeJob.company}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3 mt-3 text-sm text-[#65676B]">
                <span className="flex items-center gap-1"><MapPin size={14} />{activeJob.location}</span>
                <span className="flex items-center gap-1"><Clock size={14} />{timeAgo(activeJob.createdAt)}</span>
                <span className="bg-[#F0F2F5] text-[#1A1A1A] px-2 rounded-full text-xs py-0.5 font-medium">{activeJob.type}</span>
              </div>
              {activeJob.salary && <p className="font-semibold text-[#0B5C3F] mt-3 flex items-center gap-1.5"><Banknote size={16} /> {activeJob.salary}</p>}

              <h3 className="text-[17px] font-bold text-[#1A1A1A] mt-5 mb-1">About this job</h3>
              <p className="text-sm text-[#1A1A1A] leading-relaxed whitespace-pre-wrap break-words">{activeJob.description || "No description provided."}</p>

              <ApplyActionsCard
                kind="job"
                contact={activeJob.contactInfo}
                title={activeJob.title}
                className="mt-5"
                secondary={<>
                  <button type="button" onClick={() => toggleSaved(activeJob.id)} aria-pressed={savedJobs.includes(activeJob.id)} className={APPLY_SECONDARY}>
                    {savedJobs.includes(activeJob.id) ? <><BookmarkCheck size={17} className="text-[#0B5C3F]" />Saved</> : <><Bookmark size={17} />Save job</>}
                  </button>
                  <button type="button" onClick={() => void shareJob(activeJob)} className={APPLY_SECONDARY}><Share2 size={17} />Share job</button>
                </>}
              />
              {shareNotice && <p role="status" className="mt-2 text-center text-xs font-semibold text-[#0B5C3F]">{shareNotice}</p>}

              <p className="text-[13px] text-[#65676B] mt-5">Posted by {activeJob.ownerName || "Echat member"}</p>
              <div className="flex flex-wrap gap-2 mt-3">{ownerActions(activeJob)}</div>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="bg-white rounded-lg border border-[#DADDE1] p-4 mb-3">
            <div className="flex flex-wrap gap-3 justify-between items-center">
              <div>
                <h1 className="text-2xl font-bold text-[#1A1A1A]">Jobs</h1>
                <p className="text-[13px] text-[#65676B]">Work in Freetown, Bo, Kenema, Makeni and across Sierra Leone.</p>
              </div>
              {user && <button onClick={openCreate} className="min-h-10 bg-[#0B5C3F] hover:bg-[#094A33] text-white text-sm font-semibold px-4 rounded-md flex items-center gap-1.5"><Plus size={17} /> Post a job</button>}
            </div>
            <div className="flex flex-wrap gap-2 mt-3 pt-3 border-t border-[#E4E6EB]">
              <div className="flex items-center bg-[#F0F2F5] rounded-full px-3 py-2 flex-1 basis-full sm:basis-auto min-w-[200px] text-[#65676B]"><Search size={17} /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search jobs" className="outline-none ml-2 w-full bg-transparent text-sm text-[#1A1A1A]" /></div>
              <select aria-label="Filter by location" value={locationFilter} onChange={e => setLocationFilter(e.target.value)} className="flex-1 sm:flex-none min-h-10 bg-white border border-[#DADDE1] rounded-md px-3 text-sm"><option value="All">All locations</option>{locations.map(l => <option key={l}>{l}</option>)}</select>
              <select aria-label="Filter by job type" value={typeFilter} onChange={e => setTypeFilter(e.target.value)} className="flex-1 sm:flex-none min-h-10 bg-white border border-[#DADDE1] rounded-md px-3 text-sm"><option value="All">All types</option>{JOB_TYPES.map(t => <option key={t}>{t}</option>)}</select>
            </div>
          </div>

          {isLoading ? (
            <div className="py-10 flex justify-center text-[#65676B]"><Loader2 className="animate-spin" size={24} /></div>
          ) : loadError ? (
            <div className="bg-white rounded-lg border border-[#DADDE1] p-5 text-center"><p className="text-sm text-[#1A1A1A]">Could not load jobs. Check your connection and try again.</p><button onClick={() => void loadJobs()} className="mt-3 px-4 py-2 rounded-md bg-[#E4E6EB] hover:bg-[#D8DADF] text-[#1A1A1A] text-sm font-semibold">Try again</button></div>
          ) : filtered.length === 0 ? (
            <div className="bg-white rounded-lg border border-[#DADDE1] px-6 py-10 text-center">
              <div className="mx-auto mb-3 h-14 w-14 rounded-full bg-[#E7F1EC] text-[#0B5C3F] flex items-center justify-center"><Briefcase size={26} /></div>
              <h3 className="font-semibold text-[#1A1A1A]">{jobs.length ? "No jobs found" : "No jobs yet"}</h3>
              <p className="text-sm text-[#65676B] mt-1">{jobs.length ? "Try a different search, town or job type." : "If you are hiring, post the first job here."}</p>
            </div>
          ) : (
            <div className="grid gap-2">
              {filtered.map(job => (
                <div key={job.id} onClick={() => setSelectedJobId(job.id)} className="bg-white rounded-lg border border-[#DADDE1] p-3 sm:p-4 flex gap-3 cursor-pointer hover:bg-[#F7F8FA] transition">
                  <ListingImage src={job.image} name={job.company} className="w-14 h-14 rounded-lg" />
                  <div className="flex-1 min-w-0">
                    <h3 className="font-semibold text-[17px] text-[#1A1A1A] leading-snug break-words">{job.title}</h3>
                    <p className="text-[#1A1A1A] text-sm truncate">{job.company}</p>
                    <p className="text-[#65676B] text-[13px] flex flex-wrap items-center gap-x-3 gap-y-1 mt-1"><span className="flex items-center gap-1"><MapPin size={14} />{job.location}</span><span className="flex items-center gap-1"><Clock size={14} />{timeAgo(job.createdAt)}</span><span className="bg-[#F0F2F5] text-[#1A1A1A] px-2 rounded-full text-xs py-0.5 font-medium">{job.type}</span></p>
                    {job.description && <p className="text-sm text-[#1A1A1A] mt-2 line-clamp-2 break-words">{job.description}</p>}
                    {job.salary && <p className="font-semibold text-[#0B5C3F] text-sm mt-1">{job.salary}</p>}
                    <div className="flex flex-wrap gap-2 mt-3">
                      <button onClick={(e) => { e.stopPropagation(); setSelectedJobId(job.id); }} className="px-4 py-1.5 rounded-md text-sm font-semibold bg-[#E7F1EC] hover:bg-[#CFE3D8] text-[#0B5C3F]">View job</button>
                      {ownerActions(job)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {showForm && (
        <div className="fixed inset-0 bg-black/50 flex items-end sm:items-center justify-center sm:p-4 z-50">
          <form onSubmit={handleSave} className="ec-human bg-white rounded-t-lg sm:rounded-lg p-4 w-full max-w-md max-h-[92vh] overflow-y-auto space-y-2.5">
            <div className="flex justify-between items-center pb-2 border-b border-[#E4E6EB]"><h2 className="font-bold text-lg text-[#1A1A1A]">{editingJob ? "Edit job" : "Post a job"}</h2><button type="button" aria-label="Close" onClick={() => setShowForm(false)} className="grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] hover:bg-[#D8DADF]"><X size={18} /></button></div>
            <input required placeholder="Job title *" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} className="w-full border border-[#DADDE1] rounded-md px-3 py-2.5 text-sm focus:outline-none focus:border-[#0B5C3F]" />
            <input required placeholder="Company *" value={form.company} onChange={e => setForm({ ...form, company: e.target.value })} className="w-full border border-[#DADDE1] rounded-md px-3 py-2.5 text-sm focus:outline-none focus:border-[#0B5C3F]" />
            <div className="flex gap-2">
              <input list="job-locations" placeholder="Location" value={form.location} onChange={e => setForm({ ...form, location: e.target.value })} className="border border-[#DADDE1] rounded-md px-3 py-2.5 text-sm flex-1 min-w-0 bg-white" />
              <datalist id="job-locations">{COMMON_LOCATIONS.map(l => <option key={l} value={l} />)}</datalist>
              <select aria-label="Job type" value={form.type} onChange={e => setForm({ ...form, type: e.target.value as JobType })} className="border border-[#DADDE1] rounded-md px-3 py-2.5 text-sm flex-1 min-w-0 bg-white">{JOB_TYPES.map(t => <option key={t}>{t}</option>)}</select>
            </div>
            <input placeholder="Pay, e.g. Le 3,000,000 a month" value={form.salary} onChange={e => setForm({ ...form, salary: e.target.value })} className="w-full border border-[#DADDE1] rounded-md px-3 py-2.5 text-sm focus:outline-none focus:border-[#0B5C3F]" />
            <textarea placeholder="What the job is, hours, and who can apply" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} className="w-full border border-[#DADDE1] rounded-md px-3 py-2.5 text-sm focus:outline-none focus:border-[#0B5C3F]" rows={3} />
            <ApplyMethodField kind="job" idPrefix="job-apply" method={form.applyMethod} value={form.applyValue}
              onMethod={applyMethod => { setForm({ ...form, applyMethod }); setFormError(""); }}
              onValue={applyValue => setForm({ ...form, applyValue })}
              labelClassName="block text-sm font-semibold text-[#1A1A1A] mt-1 mb-1"
              inputClassName="w-full border border-[#DADDE1] rounded-md px-3 py-2.5 text-sm focus:outline-none focus:border-[#0B5C3F] bg-white" />
            <ListingPhotoPicker currentImage={editingJob?.image} value={photo} onChange={setPhoto} disabled={isSaving} />
            {formError && <p role="alert" className="text-sm text-[#E41E3F]">{formError}</p>}
            <button type="submit" disabled={isSaving} className="w-full min-h-11 bg-[#0B5C3F] hover:bg-[#094A33] text-white text-[15px] font-semibold rounded-md mt-1 disabled:opacity-60">{isSaving ? "Saving…" : editingJob ? "Save changes" : "Post job"}</button>
          </form>
        </div>
      )}
    </div>
  );
}
export { Jobs };
