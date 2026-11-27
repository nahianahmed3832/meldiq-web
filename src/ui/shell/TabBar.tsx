import { useLocaleRender } from "../../i18n/Localized";
import { text as uiText } from "../../i18n";
import { AtSign, House, MessageSquareText } from "lucide-react";
import { useOrbit } from "../../application/orbit";
import { navigate, type Section } from "../../application/router";
import { mentionCount, unreadPeopleCount } from "../selectors";
import { useIncomingRequestCount } from "../people/connectionRequests";
import { useT } from "../../i18n";
import { capCount } from "../unread";
import { LookAvatar } from "../people/NameStyle";
import { supportTitle } from "../support/SupportInbox";
/** Phones: the bottom tab bar (hidden inside a conversation, like the phone app). */
export function TabBar({ section, hidden, onSupport, supportCount = 0 }: { section: Section; hidden: boolean; onSupport?: () => void; supportCount?: number }) {
  useLocaleRender();
  // Unread DMs and people waiting for an answer to their connection request, as on the rail.
  const dms = useOrbit(unreadPeopleCount) + useIncomingRequestCount();
  const mentions = useOrbit(mentionCount);
  const t = useT();
  const supportLabel = supportTitle(t);
  const me = useOrbit((s) => s.me);
  const photoRev = useOrbit((s) => (s.me ? s.users[s.me.userId]?.photoRev : null));
  const online = useOrbit((s) => s.connection === "online");
  const tabs = [
    { key: "home" as const, label: t("nav_home"), icon: <House size={21} />, count: 0 },
    // The mascot is the messages entry here too (community-first brief §G).
    { key: "dms" as const, label: t("nav_messages"), icon: <img className="tab-mascot" src="/meldling-96.webp" width={24} height={24} alt="" draggable={false} />, count: dms },
    { key: "activity" as const, label: t("nav_activity"), icon: <AtSign size={21} />, count: mentions },
    // You (as the Android app): your avatar, its dot your connection; your account, Saved and every setting.
    {
      key: "settings" as const,
      label: t("nav_you"),
      icon: <LookAvatar userId={me?.userId ?? ""} name={me?.displayName ?? uiText("workspace.nav_you")} colorIndex={me?.avatarColor ?? 0} photoRev={photoRev} size={24} online={online} />,
      count: 0,
    },
  ];
  return (
    <nav className={`tabbar${hidden ? " hidden" : ""}${onSupport ? " with-support" : ""}`} aria-label={uiText("workspace.interface.sections_9bae918")}>
      {tabs.map((t) => (
        <button
          key={t.key}
          aria-current={
            section === t.key || (t.key === "home" && section === "lobby") || (t.key === "settings" && section === "later") || (t.key === "dms" && section === "friends") ? "page" : undefined
          }
          onClick={() => navigate(t.key === "settings" ? { section: "settings", settingsPage: "you" } : { section: t.key })}
        >
          {t.icon}
          {t.label}
          {t.count > 0 && <span className="count accent">{capCount(t.count)}</span>}
        </button>
      ))}
      {onSupport && (
        <button
          type="button"
          aria-haspopup="dialog"
          aria-label={supportCount ? `${supportLabel}, ${supportCount} · ${t("workspace.interface.unread_messages_5b1aa06")}` : supportLabel}
          onClick={onSupport}
        >
          <MessageSquareText size={21} aria-hidden="true" />
          {t("organization.interface.support_be91940")}
          {supportCount > 0 && (
            <span className="count accent" aria-hidden="true">
              {capCount(supportCount)}
            </span>
          )}
        </button>
      )}
    </nav>
  );
}
