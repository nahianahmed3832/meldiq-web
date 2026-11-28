import { OPEN_SPARK } from "../../application/experienceNavigation";
import { recordVisit } from "../../application/personalHistory";
import { useLocaleRender } from "../../i18n/Localized";
import { StatePanel } from "../components/StatePanel";
import { text as uiText } from "../../i18n";
import { useT as useLocalization } from "../../i18n";
import { byActivity, markAllReadTargets, unreadOf } from "../selectors";
import { actionFor, comboOf } from "../../application/shortcuts";
import { ShortcutsDialog } from "../dialogs/ShortcutsDialog";
import { usePushToTalk } from "../call/usePushToTalk";
import { quietContextMenu } from "../components/Overlay";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { shallowEqual, useEngine, useOrbit } from "../../application/orbit";
import { getPrefs, setPrefs, usePrefs } from "../../application/prefs";
import { ConsentPage } from "../oauth/ConsentPage";
import { isFullPage, navigate, replaceRoutePath, type Route, routeHref, useRoute } from "../../application/router";
import { rememberPlace } from "../../application/lastPlace";
import { rememberReturning } from "../../application/splash";
import { ConversationView, MessagesSkeleton } from "../chat/ConversationView";
import { SidePanel } from "../chat/SidePanel";
import { DockedPeoplePanel } from "../chat/PeoplePanels";
import { CallLayer } from "../call/CallLayer";
import { INVITE_EVENT } from "../call/callShared";
import { ChannelBrowser } from "../dialogs/ChannelBrowser";
import { IdentityReview } from "../dialogs/IdentityReview";
import { NewGroupDialog } from "../dialogs/NewGroupDialog";
import { NewMessageDialog } from "../dialogs/NewMessageDialog";
import { CreateWorkspaceDialog, JoinWorkspaceDialog } from "../dialogs/WorkspaceDialogs";
import { SearchDialog } from "../dialogs/SearchDialog";
import { CreateCommunityDialog } from "../community/CreateCommunityDialog";
import { JOIN_INVITE_EVENT, OPEN_TEMPLATE_EVENT, openInApp } from "../chat/inAppLinks";
import { TemplatePreviewDialog } from "../community/TemplatePreviewDialog";
import { noteGuideVisit } from "../../sync/guide";
import { GUIDE_EVENT } from "../community/GuideOnboarding";
import { OPEN_PROFILE_EVENT, ProfileDialog, type ProfileRequest } from "../people/ProfileDialog";
import { ConnectionRequestWatcher } from "../people/ConnectionRequestViews";
import { ConnectionsDialog, MessageRequestsDialog } from "../people/ConnectionsDialog";
import { ActivityView } from "../views/ActivityView";
import { DiscoverView } from "../views/DiscoverView";
import { FriendsView } from "../views/FriendsView";
import { LaterView } from "../later/LaterView";
import { HomeView } from "../views/HomeView";
import { BRAND } from "../../application/brand";
import { Notices } from "./Notices";
import { SettingsWindow } from "./SettingsWindow";
import { Rail } from "./Rail";
import { Sidebar } from "./Sidebar";
import { ConfirmationDialog } from "../components/ConfirmationDialog";
import { UnsavedChangesDialog } from "../components/UnsavedChanges";
import { TabBar } from "./TabBar";
import { TopBar } from "./TopBar";
import { ConnectionBanner } from "./ConnectionBanner";
import { TabIndicators } from "./TabIndicators";
import { AddMembersDialog } from "../workspace/AddMembersDialog";
import { takePendingInvite, takePendingMessage, takePendingTemplate, takeReferral } from "../../application/pendingInvite";
import { type DiscordReturn, takeDiscordReturn } from "../../application/discordReturn";
import { accountSelection, rememberSelection } from "../../sync/workspaceSelection";
import { LOBBY_FEATURE } from "../../sync/lobby";
import { useLobbyLanding } from "../lobby/useLobbyLanding";
import { PHONE_LAYOUT } from "../../application/viewport";
import { PlusRenewalNotice } from "../mojo/PlusRenewalNotice";
import { PlusSupportNotice } from "../mojo/PlusSupportNotice";
import { UserPanel } from "./UserPanel";
import { useWelcomeStage } from "../../application/welcome";
import { WelcomeFlow } from "../auth/WelcomeFlow";
import { SkipToContent } from "./SkipToContent";
import { SupportInbox } from "../support/SupportInbox";
import { useStaffSupport } from "../support/useStaffSupport";
const SparkAssistant = lazy(() => import("../experience/SparkAssistant").then((m) => ({ default: m.SparkAssistant })));
const SettingsView = lazy(() => import("../settings/SettingsView").then((m) => ({ default: m.SettingsView })));
const WorkspaceView = lazy(() => import("../workspace/WorkspaceView").then((m) => ({ default: m.WorkspaceView })));
const LobbyPage = lazy(() => import("../lobby/LobbyPage").then((m) => ({ default: m.LobbyPage })));
/** What shows behind settings opened straight from a link: Home. */
const HOME_ROUTE: Route = { section: "home", communityId: null, conversationId: null, panel: null, threadRoot: null, settingsPage: "profile", workspacePage: "overview" };
/** Whether the phone layout applies (one screen at a time), following the window as it's resized. */
function usePhoneLayout(): boolean {
  const [phone, setPhone] = useState(() => typeof window !== "undefined" && window.matchMedia(PHONE_LAYOUT).matches);
  useEffect(() => {
    const q = window.matchMedia(PHONE_LAYOUT);
    const on = () => setPhone(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return phone;
}
export type ShellDialog =
  | { kind: "sparkAssistant" }
  | {
      kind: "search";
    }
  | {
      kind: "new";
    }
  | {
      kind: "newGroup";
    }
  | {
      kind: "channels";
    }
  | {
      kind: "identity";
      userId: string;
    }
  | {
      kind: "createWorkspace";
      discord?: DiscordReturn | null;
    }
  | {
      kind: "joinWorkspace";
      code?: string;
    }
  // Community parity E: a template link's preview ("Create a community from this template").
  | {
      kind: "template";
      code: string;
    }
  | {
      kind: "connections";
    }
  | {
      kind: "requests";
    }
  | {
      kind: "addMembers";
      orgId?: string;
    }
  | {
      kind: "shortcuts";
    }
  | null;
/**
 * The signed-in frame: workspace rail, top bar, sidebar, the main column and an optional side panel; on phones a single
 * column with a bottom tab bar. Keyboard: ⌘/Ctrl+K search, Alt+↑/↓ previous or next conversation, Esc closes overlays.
 */
export function Shell({ onSignedOut }: { onSignedOut: () => void }) {
  useLocaleRender();
  const l10n = useLocalization();
  const engine = useEngine();
  const route = useRoute();
  const prefs = usePrefs();
  const welcome = useWelcomeStage(engine.device.account?.id);
  const orgIds = useOrbit((s) => s.orgs.map((o) => o.id), shallowEqual);
  const communities = useOrbit((s) => s.server?.features.includes("community-channels") ?? false);
  const activeConversation = useOrbit((s) => (route.conversationId ? s.conversations[route.conversationId] : undefined));
  const channelCommunity = activeConversation?.type === "CHANNEL" && route.section === "home" ? activeConversation.orgId : null;
  const known = !!activeConversation && (!route.communityId || route.communityId === channelCommunity);
  const phone = usePhoneLayout();
  const windowed = isFullPage(route.section) && !phone;
  // The last ordinary view, kept behind the settings window.
  const [behind, setBehind] = useState<Route | null>(null);
  useEffect(() => {
    if (!isFullPage(route.section)) setBehind(route);
  }, [route]);
  const backdrop = windowed ? (behind ?? HOME_ROUTE) : route;
  const knownView = useOrbit((s) => {
    const c = backdrop.conversationId ? s.conversations[backdrop.conversationId] : undefined;
    return !!c && (!backdrop.communityId || (c.type === "CHANNEL" && c.orgId === backdrop.communityId));
  });
  const synced = useOrbit((s) => s.synced);
  const lobbies = useOrbit((s) => s.server?.features.includes(LOBBY_FEATURE) ?? false);
  const [drawer, setDrawer] = useState(false);
  const [dialog, setDialog] = useState<ShellDialog>(null);
  useEffect(() => {
    const open = () => setDialog({ kind: "sparkAssistant" });
    window.addEventListener(OPEN_SPARK, open);
    return () => window.removeEventListener(OPEN_SPARK, open);
  }, []);
  usePushToTalk();
  const linkedOrg = known && channelCommunity && orgIds.includes(channelCommunity) ? channelCommunity : null;
  const orgId = linkedOrg ?? (prefs.orgId && orgIds.includes(prefs.orgId) ? prefs.orgId : (orgIds[0] ?? null));
  const orgName = useOrbit((s) => s.orgs.find((o) => o.id === orgId)?.name ?? "");
  const orgs = useOrbit((s) => s.orgs, shallowEqual);
  useEffect(() => {
    if (orgId !== prefs.orgId && synced) setPrefs({ orgId });
  }, [orgId, prefs.orgId, synced]);
  useEffect(() => {
    if (synced && linkedOrg && !route.communityId) replaceRoutePath(routeHref({ ...route, communityId: linkedOrg }));
  }, [synced, linkedOrg, route]);
  useLobbyLanding(orgId, route, phone);
  // The account's selected workspace, shared with the phone (PUT /v2/account/preferences): adopted once when the app
  // opens, then every switch made here is saved for the other devices. Best effort: if either call fails, this browser
  // keeps its own choice and nothing else is affected.
  const adopted = useRef(false);
  const saved = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!synced || adopted.current) return;
    adopted.current = true;
    if (linkedOrg) return;
    accountSelection(engine)
      .then((id) => {
        if (id && orgIds.includes(id) && id !== getPrefs().orgId) setPrefs({ orgId: id });
      })
      .catch(() => undefined);
  }, [synced, engine, orgIds, linkedOrg]);
  useEffect(() => {
    if (!synced || !adopted.current) return;
    if (saved.current === undefined || saved.current === orgId) {
      saved.current ??= orgId;
      return;
    }
    saved.current = orgId;
    rememberSelection(engine, orgId).catch(() => undefined);
  }, [orgId, synced, engine]);
  // Invalidate the previous window before paint; position only after the new page renders.
  const selected = isFullPage(route.section) || (route.communityId && !known) ? null : route.conversationId;
  useLayoutEffect(() => {
    void engine.openConversation(selected);
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) void engine.openConversation(selected);
    };
    window.addEventListener("pageshow", restored);
    setDrawer(false);
    // Batch B8b: opening a channel ticks the community guide's tasks that point to it (kept on this browser).
    const c = selected ? engine.state.get().conversations[selected] : null;
    const guide = c?.orgId ? (engine.state.get().orgs.find((o) => o.id === c.orgId)?.guide ?? null) : null;
    if (c?.orgId && guide) void noteGuideVisit(engine.store, c.orgId, guide, c.id).then((changed) => changed && window.dispatchEvent(new Event(GUIDE_EVENT)));
    return () => window.removeEventListener("pageshow", restored);
  }, [engine, selected, route.section]);
  const visitId = !isFullPage(route.section) && route.section !== "oauth" && known ? route.conversationId : null;
  useEffect(() => {
    if (synced && visitId) void recordVisit(engine.store, visitId).catch(() => undefined);
  }, [engine, synced, visitId]);
  // Where the person is, for the next time Meldiq opens (application/lastPlace.ts); settings windows aren't places.
  useEffect(() => {
    if (!isFullPage(route.section) && route.section !== "oauth" && ((route.conversationId && known) || route.section === "lobby")) {
      rememberPlace(engine.device.userId, routeHref({ ...route, communityId: linkedOrg ?? route.communityId }));
    }
  }, [engine, route, known, linkedOrg]);
  // From now on this browser opens straight into the app's frame, not the launch screen (application/splash.ts).
  useEffect(() => rememberReturning(true), []);
  // A conversation this account can no longer see (removed, or another workspace's link) closes.
  useEffect(() => {
    if (synced && route.conversationId && !known) {
      engine.notice("info", uiText("workspace.interface.that_conversation_isn_t_available_to_you_949dba6"));
      navigate({ section: isFullPage(route.section) ? "home" : route.section }, true);
    }
  }, [synced, known, route.conversationId, route.section, engine]);
  // Someone's profile, opened from a name or a member list anywhere.
  const [profile, setProfile] = useState<ProfileRequest | null>(null);
  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<ProfileRequest>).detail;
      if (d?.userId) setProfile({ ...d, name: d.name ?? uiText("settings.profile") });
    };
    window.addEventListener(OPEN_PROFILE_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_PROFILE_EVENT, onOpen);
  }, []);
  // An invitation link opened in this tab (/join/<code>, kept through signing in): Join with its preview, once.
  useEffect(() => {
    if (!synced) return;
    // Joined through someone's invite link to Meldiq: claimed once (the server decides whether it still counts).
    const referral = engine.device.account ? takeReferral() : null;
    if (referral) void engine.api.call("POST", "/v2/billing/referral/claim", { body: { code: referral } }).catch(() => undefined);
    const code = takePendingInvite();
    if (code) return setDialog({ kind: "joinWorkspace", code });
    // A template link opened in this tab (/template/<code>): its preview, once.
    const template = takePendingTemplate();
    if (template) return setDialog({ kind: "template", code: template });
    // A message link opened in this tab: that conversation, at that message.
    const message = takePendingMessage();
    if (message) openInApp(engine, `${location.origin}${message}`);
    // Back from Discord after adding Meldiq's bot (or cancelling): the import picks up where it left off.
    const discord = takeDiscordReturn();
    if (discord) setDialog({ kind: "createWorkspace", discord });
  }, [synced, engine]);
  // Invite people from a call (ConnectedCallPanel, CallStage): the community's Invite dialog.
  useEffect(() => {
    const onInvite = (e: Event) => setDialog({ kind: "addMembers", orgId: String((e as CustomEvent).detail ?? "") || undefined });
    window.addEventListener(INVITE_EVENT, onInvite);
    return () => window.removeEventListener(INVITE_EVENT, onInvite);
  }, []);
  // An invite link clicked inside a chat opens Join with its code (batch B4b).
  useEffect(() => {
    const onInvite = (e: Event) => setDialog({ kind: "joinWorkspace", code: String((e as CustomEvent).detail ?? "") });
    window.addEventListener(JOIN_INVITE_EVENT, onInvite);
    return () => window.removeEventListener(JOIN_INVITE_EVENT, onInvite);
  }, []);
  // A template link clicked inside a chat opens its preview (community parity E).
  useEffect(() => {
    const onTemplate = (e: Event) => setDialog({ kind: "template", code: String((e as CustomEvent).detail ?? "") });
    window.addEventListener(OPEN_TEMPLATE_EVENT, onTemplate);
    return () => window.removeEventListener(OPEN_TEMPLATE_EVENT, onTemplate);
  }, []);
  useEffect(() => {
    const focus = () => engine.setFocused(document.visibilityState === "visible" && document.hasFocus());
    focus();
    window.addEventListener("focus", focus);
    window.addEventListener("blur", focus);
    document.addEventListener("visibilitychange", focus);
    return () => {
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", focus);
      document.removeEventListener("visibilitychange", focus);
    };
  }, [engine]);
  const order = useOrbit((s) => {
    const ids = Object.values(s.conversations)
      .filter((c) => c.orgId === null || c.orgId === orgId)
      .sort(byActivity(s))
      .map((c) => c.id);
    return ids;
  }, shallowEqual);
  const unread = useOrbit((s) => order.filter((id) => unreadOf(s, id) > 0), shallowEqual);
  const readTargets = useOrbit((s) => markAllReadTargets(s, orgId), shallowEqual);
  const inCall = useOrbit((s) => s.call.phase !== "idle");
  const connection = useOrbit((s) => s.connection);
  // Settings › Shortcuts (application/shortcuts.ts): the person's combinations, else the defaults.
  useEffect(() => {
    const go = (list: string[], delta: number) => {
      if (!list.length) return;
      const i = route.conversationId ? list.indexOf(route.conversationId) : -1;
      const next = i < 0 ? list[delta > 0 ? 0 : list.length - 1] : list[Math.max(0, Math.min(list.length - 1, i + delta))];
      if (next) navigate({ section: isFullPage(route.section) ? "home" : route.section, conversationId: next });
    };
    const onKey = (e: KeyboardEvent) => {
      const combo = comboOf(e);
      const action = combo ? actionFor(getPrefs().keybinds, combo) : null;
      if (!action) {
        if (e.key === "Escape" && drawer) setDrawer(false);
        return;
      }
      if ((action === "toggleMute" || action === "toggleDeafen") && !inCall) return;
      e.preventDefault();
      if (action === "search") setDialog({ kind: "search" });
      else if (action === "showShortcuts") setDialog({ kind: "shortcuts" });
      else if (action === "prevConversation" || action === "nextConversation") go(order, action === "nextConversation" ? 1 : -1);
      else if (action === "prevUnread" || action === "nextUnread")
        go(
          unread.filter((id) => id !== route.conversationId),
          action === "nextUnread" ? 1 : -1,
        );
      else if (action === "markCommunityRead") void Promise.all(readTargets.map((c) => engine.markRead(c)));
      else if (action === "toggleMute") void engine.calls.toggleMicrophone();
      else if (action === "toggleDeafen") void engine.calls.toggleDeafen();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [order, unread, readTargets, inCall, route, drawer, engine]);
  // Settings and community settings float over the app on desktop and tablets (SettingsWindow); behind them stays the
  // last ordinary view. Phones show them full screen, as before.
  const view = backdrop;
  const section = view.section;
  const settings = isFullPage(section);
  const phoneList = !view.conversationId && (section === "home" || section === "dms");
  // Phones (brief v4 §18, after the Android app): Home is the community rail beside the channels; the lists and a
  // conversation have their own headers, so the top bar steps aside there.
  const phoneFrame = `${phoneList && section === "home" ? " phone-home" : ""}${phoneList || section === "settings" || (view.conversationId && !settings) ? " phone-bare" : ""}`;
  const ctx = useMemo(() => ({ open: (d: ShellDialog) => setDialog(d) }), []);
  const supportRoute = section === "griipbuddy-support";
  const support = useStaffSupport(supportRoute);
  const openSupport = support.queue?.markets.length ? () => navigate({ section: "griipbuddy-support" }) : undefined;
  // "Log in with Meldiq" (API 0.65.0 batch B): the consent page stands alone, without the app around it.
  if (route.section === "oauth") return <ConsentPage />;
  if (welcome !== null && welcome >= 0 && engine.device.account) return <WelcomeFlow accountId={engine.device.account.id} stage={welcome} onFinish={(section) => navigate({ section })} />;
  let full = null;
  if (route.section === "settings") full = <SettingsView page={route.settingsPage} onSignedOut={onSignedOut} />;
  else if (route.section === "workspace") full = <WorkspaceView key={orgId} orgId={orgId} page={route.workspacePage} onDialog={ctx.open} />;
  // Settings and administration load on first use, keeping the first page load small.
  if (full)
    full = (
      <Suspense
        fallback={
          <section className="main">
            <StatePanel loading title={uiText("common.status.loading")} />
          </section>
        }
      >
        {full}
      </Suspense>
    );
  let main;
  if (settings) main = full;
  else if (view.conversationId && knownView) main = <ConversationView key={view.conversationId} id={view.conversationId} route={view} onDialog={ctx.open} />;
  // Opening (a reload, a return) on a conversation the first sync hasn't brought yet: its skeleton, not Home for a moment.
  else if (view.conversationId && !synced)
    main = (
      <section className="main conversation" aria-busy="true">
        <MessagesSkeleton />
      </section>
    );
  else if (section === "activity") main = <ActivityView orgId={orgId} />;
  else if (section === "later") main = <LaterView key={engine.store.name} onSearch={() => setDialog({ kind: "search" })} />;
  else if (section === "discover") main = <DiscoverView onSearch={() => setDialog({ kind: "search" })} />;
  else if (section === "lobby" && orgId && lobbies)
    main = (
      <Suspense
        fallback={
          <section className="main">
            <StatePanel loading title={uiText("common.status.loading")} />
          </section>
        }
      >
        <LobbyPage key={orgId} orgId={orgId} />
      </Suspense>
    );
  // The Messages home is Friends (2026-10-28, after the owner's reference), as is /friends.
  else if (section === "friends" || section === "dms") main = <FriendsView onNewMessage={() => setDialog({ kind: "new" })} />;
  else main = <HomeView orgId={orgId} section={section} onDialog={ctx.open} />;
  return (
    <div className={`app${phoneFrame}`} data-section={section} data-connection={connection} onContextMenu={quietContextMenu}>
      <SkipToContent />
      {/* Desktop: a slim brand bar across the window (the reference's title strip); everything else lives in the panels. */}
      <div className="brandbar" aria-hidden="true">
        <img src="/meldling-96.webp" width={18} height={18} alt="" draggable={false} />
        <span>{BRAND.name}</span>
      </div>
      <Rail orgId={orgId} section={section} onDialog={ctx.open} onSupport={phone ? undefined : openSupport} supportCount={support.count} />
      {supportRoute ? (
        <div className="workspace">
          <ConnectionBanner />
          <div className="body">
            <SupportInbox support={support} onExit={() => navigate({ section: "dms" })} />
          </div>
        </div>
      ) : (
        <div className={`workspace${settings ? "" : " with-sidebar"}`}>
          <TopBar menuOpen={drawer} onMenu={() => setDrawer((d) => !d)} onSearch={() => setDialog({ kind: "search" })} section={section} orgId={orgId} />
          <ConnectionBanner />
          <div className={`body${view.conversationId ? " has-conversation" : ""}${phoneList ? " phone-list" : " phone-main"}${settings ? " settings-mode" : ""}`}>
            {!settings && <Sidebar orgId={orgId} section={section === "friends" ? "dms" : section} open={drawer} onDialog={ctx.open} />}
            {drawer && !settings && <div className="sidebar-scrim" onClick={() => setDrawer(false)} aria-hidden="true" />}
            {main}
            {!settings && view.conversationId && knownView && view.panel && <SidePanel route={view} />}
            {!settings && view.conversationId && knownView && !view.panel && <DockedPeoplePanel conversationId={view.conversationId} route={view} />}
          </div>
        </div>
      )}
      {windowed && (
        <SettingsWindow
          label={route.section === "workspace" ? uiText("workspace.interface.value0_settings_5f9bb7e", { value0: orgName }) : l10n("settings.title")}
          onClose={() => navigate(behind ?? HOME_ROUTE)}
        >
          {full}
        </SettingsWindow>
      )}
      <TabBar
        section={route.section}
        hidden={!!route.conversationId || route.section === "workspace" || (route.section === "settings" && route.settingsPage !== "you")}
        onSupport={openSupport}
        supportCount={support.count}
      />
      <Notices />
      <UnsavedChangesDialog />
      <ConfirmationDialog />
      {!phone && !settings && <UserPanel />}
      <PlusSupportNotice blocked={!!dialog || !!profile || drawer} />
      <PlusRenewalNotice blocked={!!dialog || !!profile || drawer} />
      <TabIndicators />
      <ConnectionRequestWatcher />
      <CallLayer />
      {dialog?.kind === "sparkAssistant" && (
        <Suspense fallback={null}>
          <SparkAssistant onClose={() => setDialog(null)} />
        </Suspense>
      )}
      {dialog?.kind === "search" && <SearchDialog orgId={orgId} onClose={() => setDialog(null)} />}
      {dialog?.kind === "shortcuts" && <ShortcutsDialog onClose={() => setDialog(null)} />}
      {dialog?.kind === "new" && <NewMessageDialog onClose={() => setDialog(null)} onNewGroup={() => setDialog({ kind: "newGroup" })} />}
      {dialog?.kind === "channels" && orgId && <ChannelBrowser orgId={orgId} onClose={() => setDialog(null)} />}
      {dialog?.kind === "identity" && <IdentityReview userId={dialog.userId} onClose={() => setDialog(null)} />}
      {dialog?.kind === "newGroup" && <NewGroupDialog onClose={() => setDialog(null)} />}
      {dialog?.kind === "createWorkspace" &&
        (communities ? (
          <CreateCommunityDialog discord={dialog.discord ?? null} onClose={() => setDialog(null)} onTemplate={(code) => setDialog({ kind: "template", code })} />
        ) : (
          <CreateWorkspaceDialog onClose={() => setDialog(null)} />
        ))}
      {dialog?.kind === "connections" && <ConnectionsDialog onClose={() => setDialog(null)} />}
      {dialog?.kind === "requests" && <MessageRequestsDialog onClose={() => setDialog(null)} />}
      {dialog?.kind === "addMembers" && (dialog.orgId ?? orgId) && (
        <AddMembersDialog orgId={(dialog.orgId ?? orgId)!} orgName={orgs.find((o) => o.id === (dialog.orgId ?? orgId))?.name ?? orgName} onClose={() => setDialog(null)} onAdded={() => undefined} />
      )}
      {profile && (
        <ProfileDialog
          key={profile.userId}
          userId={profile.userId}
          fallbackName={profile.name ?? uiText("settings.profile")}
          orgId={profile.orgId ?? null}
          near={profile.near ?? null}
          onClose={() => setProfile(null)}
        />
      )}
      {dialog?.kind === "template" && dialog.code && <TemplatePreviewDialog code={dialog.code} onClose={() => setDialog(null)} />}
      {dialog?.kind === "joinWorkspace" && <JoinWorkspaceDialog initialCode={dialog.code} onClose={() => setDialog(null)} />}
    </div>
  );
}
