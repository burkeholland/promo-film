"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { UserPlus } from "lucide-react";
import { PeoplePicker, type Person } from "@/components/people-picker";
import {
  api,
  Avatar,
  ErrorBanner,
  message,
  ToastProvider,
  TopBar,
  useToast,
  type User,
} from "@/components/ui";

type SiteRole = "member" | "creator" | "admin";
type StudioPerson = Person & {
  id: string;
  role: SiteRole;
  locked: boolean;
  signedIn: boolean;
};

const ROLES: { value: SiteRole; label: string }[] = [
  { value: "member", label: "Member" },
  { value: "creator", label: "Creator" },
  { value: "admin", label: "Admin" },
];
const label = (role: SiteRole) => ROLES.find((item) => item.value === role)!.label;
const article = (role: SiteRole) => (role === "admin" ? "an admin" : `a ${role}`);

export function AdminPeople({ user }: { user: User }) {
  return (
    <ToastProvider>
      <People user={user} />
    </ToastProvider>
  );
}

function People({ user }: { user: User }) {
  const toast = useToast();
  const [people, setPeople] = useState<StudioPerson[] | null>(null);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<Person | null>(null);
  const [role, setRole] = useState<SiteRole>("creator");
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    const result = await api<{ people: StudioPerson[] }>("/api/admin/people");
    setPeople(result.people);
  }, []);

  useEffect(() => {
    void Promise.resolve()
      .then(load)
      .catch((reason) => setError(message(reason)));
  }, [load]);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!picked) return;
    setAdding(true);
    try {
      await api("/api/admin/people", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ login: picked.login, role }),
      });
      toast(`${picked.login} is now ${article(role)}`);
      setPicked(null);
      await load();
    } catch (reason) {
      toast(message(reason), "error");
    } finally {
      setAdding(false);
    }
  }

  async function change(person: StudioPerson, next: SiteRole) {
    try {
      await api(`/api/admin/people/${person.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: next }),
      });
      toast(`${person.login} is now ${article(next)}`);
      await load();
    } catch (reason) {
      toast(message(reason), "error");
    }
  }

  return (
    <>
      <TopBar user={user} />
      <main className="page narrow">
        <div className="page-head">
          <div>
            <h1 className="wordmark">People</h1>
            <p>Anyone with GitHub can sign in. Creators can start projects. Admins manage this list.</p>
          </div>
        </div>
        <form className="admin-card add-person" onSubmit={add} aria-label="Add a person">
          <PeoplePicker value={picked} onChange={setPicked} label="Add a person" />
          <select
            className="select"
            aria-label="Role"
            value={role}
            onChange={(event) => setRole(event.target.value as SiteRole)}
          >
            {ROLES.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
          <button className="btn btn-primary" type="submit" disabled={!picked || adding}>
            <UserPlus aria-hidden="true" /> Add
          </button>
        </form>
        {error ? <ErrorBanner>{error}</ErrorBanner> : null}
        {people === null && !error ? (
          <div className="skeleton" style={{ height: 220 }} role="status" aria-busy="true" aria-label="Loading people" />
        ) : people ? (
          <section className="admin-card admin-list" aria-label="Everyone in the studio">
            {people.map((person) => (
              <div className="person" key={person.id}>
                <Avatar login={person.login} name={person.name} image={person.image} size="md" />
                <span className="who">
                  <strong>
                    {person.name || person.login}
                    {person.id === user.id ? " (you)" : ""}
                  </strong>
                  <small>
                    @{person.login}
                    {person.signedIn ? "" : " · Not signed in yet"}
                  </small>
                </span>
                {person.locked || person.id === user.id ? (
                  <span
                    className="chip quiet"
                    title={person.locked ? "Set by the server" : "You can't change your own role"}
                  >
                    {label(person.role)}
                  </span>
                ) : (
                  <select
                    className="select"
                    aria-label={`Role for ${person.login}`}
                    value={person.role}
                    onChange={(event) => void change(person, event.target.value as SiteRole)}
                  >
                    {ROLES.map((item) => (
                      <option key={item.value} value={item.value}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            ))}
          </section>
        ) : null}
      </main>
    </>
  );
}
