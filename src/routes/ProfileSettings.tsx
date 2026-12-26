import { ChangeEvent, FormEvent, useEffect, useRef, useState } from "react";
import { RotateCcw, Save, Upload } from "lucide-react";
import { UserAvatar } from "../components/UserAvatar";
import { ApiClientError, apiRequest } from "../lib/api";
import { useAuth } from "../lib/auth";
import type { User } from "../lib/types";
import { useToast } from "../components/Toast";
import { ButtonSpinner } from "../components/UiPrimitives";
import { ConfirmDialog } from "../components/Modal";

export function ProfileSettings() {
  const { notify } = useToast();
  const { user, setUser } = useAuth();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmClearAvatar, setConfirmClearAvatar] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setAvatarPreview(user?.avatarUrl || null);
  }, [user?.avatarUrl]);

  if (!user) return null;

  async function handleAvatar(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setError("");
    setMessage("");
    if (file.size > 187500) return setError("This photo is too large. Choose an image smaller than 180 KB.");
    const reader = new FileReader();
    reader.onerror = () => setError("This image could not be read. Choose another photo.");
    reader.onload = () => {
      const result = String(reader.result);
      // The existing profile API stores up to 250,000 characters per avatar.
      if (result.length > 250000) return setError("This photo is too large. Choose an image smaller than 180 KB.");
      setAvatarPreview(result);
    };
    reader.readAsDataURL(file);
  }

  function clearAvatarPreview() {
    setAvatarPreview(null);
    setConfirmClearAvatar(false);
    if (avatarInputRef.current) avatarInputRef.current.value = "";
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    setSaving(true);
    const form = new FormData(event.currentTarget);

    try {
      const body = await apiRequest<{ user: User }>("/api/user/profile", {
        method: "PATCH",
        body: JSON.stringify({
          name: String(form.get("name") || ""),
          institution: String(form.get("institution") || ""),
          fieldOfInterest: String(form.get("fieldOfInterest") || ""),
          bio: String(form.get("bio") || ""),
          website: String(form.get("website") || ""),
          avatarUrl: avatarPreview,
        }),
      });
      setUser(body.user);
      setMessage("Profile updated.");
      notify({ title: "Profile updated", tone: "success" });
    } catch (err) {
      const message = err instanceof ApiClientError ? err.message : "Profile update failed.";
      setError(message);
      notify({ title: "Profile update failed", description: message, tone: "error" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="page-section account-profile">
      <div className="section-heading">
        <div>
          <h1>Profile</h1>
          <p className="mt-2 text-slate-500">Manage your name, photo and research details.</p>
        </div>
      </div>
      <form className="settings-panel" aria-busy={saving} onSubmit={handleSubmit}>
        {message ? <div className="alert-success" role="status">{message}</div> : null}
        {error ? <div className="alert-error" role="alert">{error}</div> : null}
        <div className="profile-photo">
          <UserAvatar user={{ ...user, avatarUrl: avatarPreview }} size="lg" />
          <div className="profile-photo-text">
            <h2>Profile photo</h2>
            <p>Save the profile to apply changes to your photo.</p>
          </div>
          <div className="profile-photo-actions">
            <label className="secondary-button cursor-pointer">
              <Upload size={16} /> Choose photo
              <input ref={avatarInputRef} className="sr-only" accept="image/*" type="file" onChange={handleAvatar} />
            </label>
            <button className="secondary-button" type="button" onClick={() => setConfirmClearAvatar(true)} disabled={!avatarPreview}>
              <RotateCcw size={16} /> Clear
            </button>
          </div>
        </div>
        <div className="form-grid">
          <label>
            Display name
            <input name="name" maxLength={160} autoComplete="name" defaultValue={user.name} required />
          </label>
          <label>
            Institution
            <input name="institution" maxLength={180} autoComplete="organization" defaultValue={user.institution || ""} />
          </label>
          <label>
            Field of interest
            <select name="fieldOfInterest" defaultValue={user.fieldOfInterest || ""}>
              <option value="">Select field</option>
              <option>Chemistry</option>
              <option>Computer Science</option>
              <option>Biology</option>
              <option>Materials Science</option>
              <option>Pharmaceutical Science</option>
            </select>
          </label>
          <label>
            Website / GitHub link
            <input name="website" maxLength={240} inputMode="url" autoComplete="url" defaultValue={user.website || ""} placeholder="https://example.org" />
          </label>
        </div>
        <label>
          Bio
          <textarea name="bio" maxLength={1000} defaultValue={user.bio || ""} rows={5} />
        </label>
        <button className="primary-button w-fit" type="submit" disabled={saving}>
          {saving ? (
            <ButtonSpinner label="Saving..." />
          ) : (
            <>
              <Save className="h-4 w-4" />
              Save profile
            </>
          )}
        </button>
      </form>
      <ConfirmDialog
        open={confirmClearAvatar}
        title="Clear profile avatar?"
        description="This will remove the current avatar preview. The change is applied to your account after you save the profile."
        confirmLabel="Clear avatar"
        tone="danger"
        onCancel={() => setConfirmClearAvatar(false)}
        onConfirm={clearAvatarPreview}
      />
    </section>
  );
}
