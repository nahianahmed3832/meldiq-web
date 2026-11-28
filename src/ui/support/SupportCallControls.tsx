import { Room, RoomEvent, Track } from "livekit-client";
import { Phone, Video } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ApiError } from "../../api/client";
import { useEngine, useOrbit } from "../../application/orbit";
import { holdUpdates } from "../../application/updates";
import { screenShareSupport } from "../../call/screenShareSupport";
import { useT } from "../../i18n";
import { actOnSupportCall, expireStaffRead, joinSupportCall, readSupportCall, type StaffSupportCall, type StaffSupportCallAction, type StaffSupportCallState } from "../../sync/griipBuddySupport";
import styles from "./SupportInbox.module.css";

type CallTarget = { marketId: string; caseId: string };
type CallEvent = StaffSupportCallAction & { eventId: string };

export function SupportCallControls({ marketId, caseId, toolbar, audioCall, videoCall, screenShare }: CallTarget & {
  toolbar: HTMLElement | null;
  audioCall: boolean;
  videoCall: boolean;
  screenShare: boolean;
}) {
  const engine = useEngine();
  const t = useT();
  const personalCall = useOrbit((state) => state.call.phase !== "idle");
  const browserCanCall = typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
  const [state, setState] = useState<StaffSupportCallState | null>(null);
  const [joinId, setJoinId] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [retry, setRetry] = useState<CallEvent | null>(null);
  const [error, setError] = useState(false);
  const pendingRead = useRef<AbortController>(null);
  const pendingAction = useRef<AbortController>(null);
  const call = state?.call;
  const active = call?.state === "ACTIVE";
  const ringing = call?.state === "RINGING";
  const permitted = call?.kind === "video" ? videoCall : audioCall;

  const refresh = useCallback(async () => {
    if (document.visibilityState !== "visible" || pendingRead.current || pendingAction.current) return;
    const controller = new AbortController();
    pendingRead.current = controller;
    const clearDeadline = expireStaffRead(pendingRead, controller, 12_000);
    try {
      const result = await readSupportCall(engine, marketId, caseId, controller.signal);
      if (!controller.signal.aborted) setState(result);
    } catch (cause) {
      if (!controller.signal.aborted && cause instanceof ApiError && [401, 403, 404].includes(cause.status)) {
        setState({ available: false, call: null });
      }
    } finally {
      clearDeadline();
      if (pendingRead.current === controller) pendingRead.current = null;
    }
  }, [engine, marketId, caseId]);

  useEffect(() => {
    const poll = () => void refresh();
    poll();
    const timer = window.setInterval(poll, 4000);
    document.addEventListener("visibilitychange", poll);
    window.addEventListener("online", poll);
    return () => {
      pendingRead.current?.abort();
      pendingRead.current = null;
      pendingAction.current?.abort();
      pendingAction.current = null;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
      window.removeEventListener("online", poll);
    };
  }, [refresh]);

  useEffect(() => (active ? holdUpdates() : undefined), [active]);

  useEffect(() => {
    if (!call || call.state === "ENDED") return;
    const expiry = window.setTimeout(
      () => {
        setState((current) => {
          if (current?.call?.id !== call.id || current.call.expiresAt !== call.expiresAt || current.call.state === "ENDED") return current;
          return { ...current, call: { ...current.call, state: "ENDED", endReason: "expired" } };
        });
      },
      Math.max(0, Date.parse(call.expiresAt) - Date.now()),
    );
    return () => window.clearTimeout(expiry);
  }, [call]);

  async function send(event: CallEvent) {
    if (pendingAction.current) return;
    const controller = new AbortController();
    pendingAction.current = controller;
    pendingRead.current?.abort();
    pendingRead.current = null;
    setWorking(true);
    setError(false);
    try {
      const next = await actOnSupportCall(engine, marketId, caseId, event, controller.signal);
      if (controller.signal.aborted) return;
      setState(next);
      setRetry(null);
      if (event.action === "start" || event.action === "accept") setJoinId(next.call?.id ?? null);
      else setJoinId(null);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(true);
      const transient = cause instanceof ApiError && cause.isTransient;
      setRetry(transient ? event : null);
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) setState({ available: false, call: null });
    } finally {
      if (pendingAction.current === controller) pendingAction.current = null;
      if (!controller.signal.aborted) {
        setWorking(false);
        void refresh();
      }
    }
  }

  function act(action: StaffSupportCallAction) {
    void send({ ...action, eventId: crypto.randomUUID() });
  }

  if (!state?.available) return null;
  const cannotStart = working || personalCall || !browserCanCall;
  const startButtons = !active && !ringing && !retry && (
    <>
      {audioCall && <button className="icon-btn" type="button" disabled={cannotStart} onClick={() => act({ action: "start", kind: "audio" })} aria-label={t("calls.voiceCall")} title={t("calls.voiceCall")}>
        <Phone size={18} aria-hidden="true" />
      </button>}
      {videoCall && <button className="icon-btn" type="button" disabled={cannotStart} onClick={() => act({ action: "start", kind: "video" })} aria-label={t("calls.videoCall")} title={t("calls.videoCall")}>
        <Video size={18} aria-hidden="true" />
      </button>}
    </>
  );
  const showStatus = active || ringing || retry || error || personalCall || !browserCanCall || call?.state === "ENDED";

  return (
    <>
      {toolbar && startButtons && createPortal(startButtons, toolbar)}
      {(showStatus || (!toolbar && startButtons)) && (
        <section className={styles.callControls} aria-label={t("workspace.supportInbox.websiteCall")}>
          <div className={styles.callActions}>
            {!toolbar && startButtons}
            {ringing && (
              <>
                <p role="status">{t(call.startedBy === "staff" ? "calls.calling" : call.kind === "video" ? "calls.incomingVideo" : "calls.incomingVoice")}</p>
                {call.startedBy === "customer" && (
                  <button className="btn btn-primary" type="button" disabled={cannotStart || !permitted || Boolean(retry)} onClick={() => act({ action: "accept", callId: call.id })}>
                    {t("calls.accept")}
                  </button>
                )}
                <button className="btn" type="button" disabled={working || Boolean(retry)} onClick={() => act({ action: call.startedBy === "customer" ? "decline" : "end", callId: call.id })}>
                  {t(call.startedBy === "customer" ? "calls.decline" : "calls.endCall")}
                </button>
              </>
            )}
            {active && (
              <>
                {joinId !== call.id && (
                  <button className="btn btn-primary" type="button" disabled={cannotStart || !permitted || Boolean(retry)} onClick={() => setJoinId(call.id)}>
                    {t("workspace.supportInbox.joinCall")}
                  </button>
                )}
                <button className="btn" type="button" disabled={working || Boolean(retry)} onClick={() => act({ action: "end", callId: call.id })}>
                  {t("calls.endCall")}
                </button>
              </>
            )}
            {call?.state === "ENDED" && <small role="status">{t("calls.ended")}</small>}
            {retry && (
              <button className="btn" type="button" disabled={working} onClick={() => void send(retry)}>
                {t("workspace.supportInbox.retrySameAction")}
              </button>
            )}
          </div>
          {personalCall && <small role="status">{t("calls.call_why_busy")}</small>}
          {!browserCanCall && <small role="status">{t("calls.call_why_browser")}</small>}
          {error && <small role="alert">{t("workspace.supportInbox.callActionFailed")}</small>}
          {active && joinId === call.id && permitted && !personalCall &&
            <SupportCallMedia key={call.id} marketId={marketId} caseId={caseId} call={call} screenShare={screenShare} />}
        </section>
      )}
    </>
  );
}

function SupportCallMedia({ marketId, caseId, call, screenShare }: CallTarget & { call: StaffSupportCall; screenShare: boolean }) {
  const engine = useEngine();
  const t = useT();
  const [attempt, setAttempt] = useState(0);
  const [connection, setConnection] = useState<"joining" | "connected" | "reconnecting" | "failed">("joining");
  const [needsSound, setNeedsSound] = useState(false);
  const [microphone, setMicrophone] = useState(false);
  const [camera, setCamera] = useState(false);
  const [canShare, setCanShare] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState(false);
  const [deviceError, setDeviceError] = useState(false);
  const [changingDevice, setChangingDevice] = useState(false);
  const roomRef = useRef<Room>(null);
  const audioHost = useRef<HTMLDivElement>(null);
  const videoHost = useRef<HTMLDivElement>(null);
  const cameraHost = useRef<HTMLDivElement>(null);
  const screenHost = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const room = new Room({ adaptiveStream: true, dynacast: true });
    const mediaElements = new Map<Track, HTMLMediaElement>();
    roomRef.current = room;
    function detach(track: Track) {
      const element = mediaElements.get(track);
      if (!element) return;
      track.detach(element);
      element.remove();
      mediaElements.delete(track);
    }
    function attach(track: Track, localTrack = false) {
      if (controller.signal.aborted || mediaElements.has(track)) return;
      const target = track.source === Track.Source.ScreenShare ? screenHost.current
        : track.kind === "audio" ? audioHost.current : localTrack ? cameraHost.current : videoHost.current;
      if (!target || (localTrack && track.kind === "audio")) return;
      const element = track.attach();
      element.autoplay = true;
      element.muted = localTrack;
      if (element instanceof HTMLVideoElement) element.playsInline = true;
      mediaElements.set(track, element);
      target.append(element);
    }
    room.on(RoomEvent.TrackSubscribed, (track) => attach(track));
    room.on(RoomEvent.TrackUnsubscribed, (track) => detach(track));
    room.on(RoomEvent.LocalTrackPublished, (publication) => {
      if (publication.track) attach(publication.track, true);
      if (!controller.signal.aborted && publication.source === Track.Source.ScreenShare) setSharing(true);
    });
    room.on(RoomEvent.LocalTrackUnpublished, (publication) => {
      if (publication.track) detach(publication.track);
      if (!controller.signal.aborted && publication.source === Track.Source.ScreenShare) setSharing(false);
    });
    room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
      if (!controller.signal.aborted) setNeedsSound(!room.canPlaybackAudio);
    });
    room.on(RoomEvent.Reconnecting, () => {
      if (!controller.signal.aborted) setConnection("reconnecting");
    });
    room.on(RoomEvent.Reconnected, () => {
      if (!controller.signal.aborted) setConnection("connected");
    });
    room.on(RoomEvent.Disconnected, () => {
      if (!controller.signal.aborted) setConnection("failed");
    });

    async function connect() {
      try {
        const media = await joinSupportCall(engine, marketId, caseId, call.id, controller.signal);
        if (controller.signal.aborted) return;
        await room.connect(media.url, media.token);
        if (controller.signal.aborted) return;
        setCanShare(screenShare && media.screenShareEnabled === true && screenShareSupport().ok);
        setSharing(false);
        setShareError(false);
        setConnection("connected");
        setNeedsSound(!room.canPlaybackAudio);
      } catch {
        if (!controller.signal.aborted) setConnection("failed");
      }
    }
    void connect();
    return () => {
      controller.abort();
      roomRef.current = null;
      for (const track of mediaElements.keys()) detach(track);
      void room.disconnect().catch(() => undefined);
    };
  }, [engine, marketId, caseId, call.id, attempt, screenShare]);

  async function toggleScreen() {
    const room = roomRef.current;
    if (!room || !screenShare || !canShare || changingDevice || connection !== "connected") return;
    setChangingDevice(true);
    setShareError(false);
    try {
      await room.localParticipant.setScreenShareEnabled(!sharing, { audio: false });
    } catch {
      if (roomRef.current === room) setShareError(true);
    } finally {
      if (roomRef.current === room) {
        setSharing(room.localParticipant.isScreenShareEnabled);
        setChangingDevice(false);
      } else if (room.localParticipant.isScreenShareEnabled) {
        await room.localParticipant.setScreenShareEnabled(false).catch(() => undefined);
      }
    }
  }

  async function changeDevice(kind: "microphone" | "camera") {
    const room = roomRef.current;
    if (!room || changingDevice || connection !== "connected") return;
    setChangingDevice(true);
    setDeviceError(false);
    try {
      if (kind === "microphone") {
        await room.localParticipant.setMicrophoneEnabled(!microphone);
        if (roomRef.current === room) setMicrophone(!microphone);
      } else {
        await room.localParticipant.setCameraEnabled(!camera);
        if (roomRef.current === room) setCamera(!camera);
      }
    } catch {
      if (roomRef.current === room) setDeviceError(true);
    } finally {
      if (roomRef.current === room) setChangingDevice(false);
    }
  }

  async function enableSound() {
    const room = roomRef.current;
    if (!room) return;
    try {
      await room.startAudio();
      if (roomRef.current === room) setNeedsSound(!room.canPlaybackAudio);
    } catch {
      if (roomRef.current === room) setNeedsSound(true);
    }
  }

  return (
    <>
      <div ref={audioHost} hidden />
      <div className={styles.callVideos}>
        <div ref={screenHost} aria-label={t("calls.ariaShare")} />
      </div>
      {call.kind === "video" && (
        <div className={styles.callVideos}>
          <div ref={videoHost} aria-label={t("workspace.supportInbox.customer")} />
          <div ref={cameraHost} aria-label={t("calls.camera")} />
        </div>
      )}
      <div className={styles.callActions}>
        <small role="status">
          {t(
            connection === "connected"
              ? "calls.connected"
              : connection === "joining"
                ? "calls.connecting"
                : connection === "reconnecting"
                  ? "calls.reconnecting"
                  : "workspace.supportInbox.callConnectionFailed",
          )}
        </small>
        {connection === "connected" && (
          <>
            <button className="btn" type="button" disabled={changingDevice} onClick={() => void changeDevice("microphone")}>
              {t(microphone ? "calls.muteMicrophone" : "calls.unmuteMicrophone")}
            </button>
            {call.kind === "video" && (
              <button className="btn" type="button" disabled={changingDevice} onClick={() => void changeDevice("camera")}>
                {t(camera ? "calls.cameraOff" : "calls.cameraOn")}
              </button>
            )}
            {screenShare && canShare && (
              <button className="btn" type="button" disabled={changingDevice} onClick={() => void toggleScreen()}>
                {t(sharing ? "calls.stopSharing" : "calls.ariaShare")}
              </button>
            )}
          </>
        )}
        {connection === "failed" && (
          <button
            className="btn"
            type="button"
            onClick={() => {
              setConnection("joining");
              setMicrophone(false);
              setCamera(false);
              setCanShare(false);
              setSharing(false);
              setShareError(false);
              setNeedsSound(false);
              setChangingDevice(false);
              setAttempt((current) => current + 1);
            }}
          >
            {t("workspace.supportInbox.joinCall")}
          </button>
        )}
        {needsSound && (
          <button className="btn" type="button" onClick={() => void enableSound()}>
            {t("calls.interface.turn_on_sound_5b3654f")}
          </button>
        )}
      </div>
      {deviceError && <small role="alert">{t("calls.interface.your_microphone_or_camera_couldn_t_be_started_e2b68f8")}</small>}
      {shareError && <small role="alert">{t("workspace.supportInbox.screenShareFailed")}</small>}
      {connection === "connected" && !microphone && <small className="muted">{t("workspace.supportInbox.callMicrophoneOff")}</small>}
    </>
  );
}
