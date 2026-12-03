import { describe, expect, it, vi } from "vitest";
import { OAuth2Client } from "google-auth-library";
import { GoogleCalendarService, googleMeetUrl } from "./google-calendar.service.js";
import { GoogleMeetHostService } from "./google-meet-host.service.js";

const eventId = "advisio12345";
const meetingUrl = "https://meet.google.com/abc-defg-hij";
const details = {
  title: "Consultation", scheduledStart: "2034-01-01T01:00:00.000Z", scheduledEnd: "2034-01-01T02:00:00.000Z",
  attendees: [{ email: "adviser@example.test" }, { email: "student@example.test" }],
};
const pending = { createRequest: { status: { statusCode: "pending" } } };
const ready = { createRequest: { status: { statusCode: "success" } }, entryPoints: [{ entryPointType: "video", uri: meetingUrl }] };
const providerError = (status: number) => ({ response: { status, data: { authorization: "secret data" } } });

function mockCalendar() {
  const events = { get: vi.fn(), insert: vi.fn(), patch: vi.fn(), delete: vi.fn() };
  const wait = vi.fn().mockResolvedValue(undefined);
  const service = new GoogleCalendarService({ events } as unknown as NonNullable<ConstructorParameters<typeof GoogleCalendarService>[0]>, "primary", wait);
  const event = {
    id: eventId, summary: details.title, description: "", location: "Google Meet",
    visibility: "private", guestsCanInviteOthers: false,
    start: { dateTime: details.scheduledStart }, end: { dateTime: details.scheduledEnd },
    extendedProperties: { private: { advisioConsultation: eventId } },
  };
  return { events, wait, service, event };
}

describe("consultation Google Calendar integration", () => {
  it("keeps Calendar events on their original organizer while a separate Workspace user hosts Meet", async () => {
    vi.stubEnv("GOOGLE_CALENDAR_CLIENT_ID", "calendar-client");
    vi.stubEnv("GOOGLE_CALENDAR_CLIENT_SECRET", "calendar-client-secret");
    vi.stubEnv("GOOGLE_CALENDAR_REFRESH_TOKEN", "calendar-grant");
    vi.stubEnv("GOOGLE_CALENDAR_ID", "primary");
    vi.stubEnv("GOOGLE_MEET_COHOST_ENABLED", "true");
    vi.stubEnv("GOOGLE_MEET_ORGANIZER_REFRESH_TOKEN", "university-grant");
    vi.stubEnv("GOOGLE_MEET_ORGANIZER_EMAIL", "organizer@university.test");
    const calls: { url: string; token: string | null | undefined; method: string; data: any }[] = [];
    let savedEvent: any = null;
    let member: any = null;
    const request = vi.spyOn(OAuth2Client.prototype, "request");
    request.mockImplementation((async function (this: OAuth2Client, options: { url: string; method?: string; data?: any }) {
      const url = String(options.url);
      const method = options.method || "GET";
      calls.push({ url, token: this.credentials.refresh_token, method, data: options.data });
      if (url.startsWith("https://meet.googleapis.com/")) {
        if (url.endsWith("/spaces") && method === "POST") {
          return { data: { name: "spaces/universityRoom", meetingUri: meetingUrl } };
        }
        if (method === "GET") return { data: { members: member ? [member] : [] } };
        if (method === "POST") {
          member = { ...options.data, name: "spaces/universityRoom/members/adviser" };
          return { data: member };
        }
        if (method === "DELETE") { member = null; return { data: {} }; }
      }
      if (url.includes("/calendar/v3/")) {
        if (method === "GET") {
          if (!savedEvent) throw providerError(404);
          return { data: savedEvent };
        }
        if (method === "POST") {
          savedEvent = { ...options.data, organizer: { email: details.attendees[0].email } };
          return { data: savedEvent };
        }
        if (method === "PATCH") {
          savedEvent = { ...savedEvent, ...options.data };
          return { data: savedEvent };
        }
        if (method === "DELETE") { savedEvent = null; return { data: {} }; }
      }
      throw new Error("Unexpected provider request");
    }) as unknown as typeof OAuth2Client.prototype.request);
    try {
      const service = new GoogleCalendarService();
      // Being the Calendar organizer does not make this adviser the separate Meet owner.
      const options = { ...details, coHost: { email: details.attendees[0].email, displayName: "Adviser" } };
      await expect(service.createMeetConsultation(eventId, options)).resolves.toMatchObject({ coHostName: "Adviser" });
      expect(member).toMatchObject({ email: options.coHost.email, role: "COHOST" });
      await service.updateConsultation(eventId, { ...options, title: "Rescheduled consultation" }, meetingUrl);
      await service.cancelConsultation(eventId);
      const calendarCalls = calls.filter(({ url }) => url.includes("/calendar/v3/"));
      const meetCalls = calls.filter(({ url }) => url.startsWith("https://meet.googleapis.com/"));
      expect(calendarCalls.length).toBeGreaterThan(0);
      expect(meetCalls.length).toBeGreaterThan(0);
      expect(calendarCalls.every(({ token }) => token === "calendar-grant")).toBe(true);
      expect(meetCalls.every(({ token }) => token === "university-grant")).toBe(true);
      expect(meetCalls.find(({ method }) => method === "POST")?.data.config).toEqual({ accessType: "RESTRICTED", moderation: "ON" });
      expect(savedEvent).toBeNull();
      expect(member).toBeNull();
    } finally {
      request.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("retains conference-record access through the original Calendar organizer for older meetings", async () => {
    vi.stubEnv("GOOGLE_CALENDAR_CLIENT_ID", "calendar-client");
    vi.stubEnv("GOOGLE_CALENDAR_CLIENT_SECRET", "calendar-client-secret");
    vi.stubEnv("GOOGLE_CALENDAR_REFRESH_TOKEN", "calendar-grant");
    vi.stubEnv("GOOGLE_MEET_COHOST_ENABLED", "true");
    vi.stubEnv("GOOGLE_MEET_ORGANIZER_REFRESH_TOKEN", "university-grant");
    const tokens: (string | null | undefined)[] = [];
    const actual = { startTime: "2024-01-01T01:04:00.000Z", endTime: "2024-01-01T01:35:00.000Z" };
    const request = vi.spyOn(OAuth2Client.prototype, "request");
    request.mockImplementation((async function (this: OAuth2Client) {
      tokens.push(this.credentials.refresh_token);
      if (this.credentials.refresh_token === "university-grant") throw providerError(403);
      return { data: { conferenceRecords: [actual] } };
    }) as unknown as typeof OAuth2Client.prototype.request);
    try {
      await expect(new GoogleCalendarService().consultationActualTimes(meetingUrl,
        new Date("2024-01-01T01:00:00.000Z"), new Date("2024-01-01T02:00:00.000Z")))
        .resolves.toEqual({ actualStart: new Date(actual.startTime), actualEnd: new Date(actual.endTime) });
      expect(tokens).toEqual(["university-grant", "calendar-grant"]);
    } finally {
      request.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("does not create a faculty meeting without automatic hosting configured", async () => {
    const { events, wait } = mockCalendar();
    const service = new GoogleCalendarService(
      { events } as unknown as NonNullable<ConstructorParameters<typeof GoogleCalendarService>[0]>,
      "primary", wait, null,
    );
    events.get.mockRejectedValue(providerError(404));
    await expect(service.createMeetConsultation(eventId, {
      ...details, coHost: { email: details.attendees[0].email, displayName: "Assigned Adviser" },
    })).rejects.toThrow("Automatic faculty hosting is unavailable");
    expect(events.insert).not.toHaveBeenCalled();
    expect(events.patch).not.toHaveBeenCalled();
  });

  it("keeps a failed co-host assignment unpublished and retries the same room", async () => {
    const { events, wait, event } = mockCalendar();
    const createRoom = vi.fn().mockResolvedValue({ name: "spaces/safeSpace", meetingUri: meetingUrl });
    const setCoHost = vi.fn().mockRejectedValueOnce(providerError(403)).mockResolvedValue(undefined);
    const service = new GoogleCalendarService(
      { events } as unknown as NonNullable<ConstructorParameters<typeof GoogleCalendarService>[0]>,
      "primary", wait, { createRoom, setCoHost } as unknown as GoogleMeetHostService,
    );
    const managed = { ...event, extendedProperties: { private: {
      advisioConsultation: eventId, advisioMeetSpace: "spaces/safeSpace", advisioMeetUrl: meetingUrl,
    } } };
    events.get.mockRejectedValueOnce(providerError(404)).mockResolvedValue({ data: managed });
    events.insert.mockResolvedValue({ data: managed });
    const options = { ...details, coHost: { email: details.attendees[0].email, displayName: "Assigned Adviser" } };
    await expect(service.createMeetConsultation(eventId, options)).rejects.toThrow("could not update the co-host");
    expect(events.patch).not.toHaveBeenCalled();
    await expect(service.createMeetConsultation(eventId, options)).resolves.toMatchObject({ coHostName: "Assigned Adviser" });
    expect(createRoom).toHaveBeenCalledTimes(1);
    expect(events.insert).toHaveBeenCalledTimes(1);
  });

  it("preserves manually supplied rooms without claiming faculty hosting", async () => {
    const { events, wait, event } = mockCalendar();
    const service = new GoogleCalendarService(
      { events } as unknown as NonNullable<ConstructorParameters<typeof GoogleCalendarService>[0]>,
      "primary", wait, null,
    );
    events.get.mockResolvedValue({ data: event });
    await expect(service.createMeetConsultation(eventId, {
      ...details, manualMeetingUrl: meetingUrl,
      coHost: { email: details.attendees[0].email, displayName: "Assigned Adviser" },
    })).resolves.toEqual({ eventId, meetingUrl });
  });

  it("assigns the chosen co-host before publishing the new room to invitees", async () => {
    const { events, wait, event } = mockCalendar();
    const createRoom = vi.fn().mockResolvedValue({ name: "spaces/safeSpace", meetingUri: meetingUrl });
    const setCoHost = vi.fn().mockResolvedValue(undefined);
    const meet = { createRoom, setCoHost } as unknown as GoogleMeetHostService;
    const service = new GoogleCalendarService(
      { events } as unknown as NonNullable<ConstructorParameters<typeof GoogleCalendarService>[0]>,
      "primary", wait, meet,
    );
    const managed = { ...event, extendedProperties: { private: {
      advisioConsultation: eventId, advisioMeetSpace: "spaces/safeSpace", advisioMeetUrl: meetingUrl,
    } } };
    events.get.mockRejectedValueOnce(providerError(404)).mockResolvedValue({ data: managed });
    events.insert.mockResolvedValue({ data: managed });
    const coHost = { email: details.attendees[0].email, displayName: "Assigned Adviser" };
    await expect(service.createMeetConsultation(eventId, { ...details, coHost }))
      .resolves.toMatchObject({ meetingUrl, coHostName: coHost.displayName });
    expect(setCoHost).toHaveBeenCalledWith("spaces/safeSpace", coHost.email);
    expect(setCoHost.mock.invocationCallOrder[0]).toBeLessThan(events.patch.mock.invocationCallOrder[0]);
    expect(events.patch).toHaveBeenCalledWith(expect.objectContaining({
      sendUpdates: "all", requestBody: expect.objectContaining({ location: meetingUrl }),
    }), expect.anything());
    await service.createMeetConsultation(eventId, { ...details, coHost });
    expect(createRoom).toHaveBeenCalledTimes(1);
  });

  it("uses actual conference times and refuses ambiguous records", async () => {
    const actual = { startTime: "2024-01-01T01:04:00.000Z", endTime: "2024-01-01T01:35:00.000Z" };
    const request = vi.fn().mockResolvedValueOnce({ data: { conferenceRecords: [actual] } })
      .mockResolvedValueOnce({ data: { conferenceRecords: [actual, { startTime: actual.startTime }] } });
    const meet = new GoogleMeetHostService({ request } as unknown as ConstructorParameters<typeof GoogleMeetHostService>[0]);
    const start = new Date("2024-01-01T01:00:00.000Z");
    const end = new Date("2024-01-01T02:00:00.000Z");
    await expect(meet.completedConference("abc-defg-hij", start, end)).resolves.toEqual({
      actualStart: new Date(actual.startTime), actualEnd: new Date(actual.endTime),
    });
    await expect(meet.completedConference("abc-defg-hij", start, end)).resolves.toBeNull();
  });

  it("waits for one Google Meet before inviting all attendees and reuses the event on retry", async () => {
    const { events, wait, service, event } = mockCalendar();
    events.get.mockRejectedValueOnce(providerError(404))
      .mockResolvedValueOnce({ data: { ...event, conferenceData: pending } })
      .mockResolvedValueOnce({ data: { ...event, conferenceData: ready } })
      .mockResolvedValue({ data: { ...event, conferenceData: ready, attendees: details.attendees } });
    events.insert.mockResolvedValue({ data: { ...event, conferenceData: pending } });
    await expect(service.createMeetConsultation(eventId, details)).resolves.toEqual({ eventId, meetingUrl });
    await expect(service.createMeetConsultation(eventId, details)).resolves.toEqual({ eventId, meetingUrl });
    expect(wait.mock.calls).toEqual([[250], [500]]);
    expect(events.insert).toHaveBeenCalledTimes(1);
    expect(events.insert).toHaveBeenCalledWith(expect.objectContaining({
      conferenceDataVersion: 1, sendUpdates: "none", requestBody: expect.objectContaining({
        id: eventId,
        conferenceData: { createRequest: { requestId: expect.any(String), conferenceSolutionKey: { type: "hangoutsMeet" } } },
      }),
    }), expect.anything());
    expect(events.patch).toHaveBeenCalledTimes(1);
    expect(events.patch).toHaveBeenCalledWith(expect.objectContaining({
      eventId, sendUpdates: "all", requestBody: expect.objectContaining({ attendees: details.attendees }),
    }), expect.anything());
  });

  it("bounds pending retries and never invites attendees before a link is ready", async () => {
    const { events, wait, service, event } = mockCalendar();
    events.get.mockResolvedValue({ data: { ...event, conferenceData: pending } });
    await expect(service.createMeetConsultation(eventId, details)).rejects.toMatchObject({ pending: true });
    expect(wait.mock.calls).toEqual([[250], [500], [1000], [2000]]);
    expect(events.patch).not.toHaveBeenCalled();
    expect(events.insert).not.toHaveBeenCalled();
  });

  it("recovers after a concurrent Calendar insert and checks event ownership", async () => {
    const { events, service, event } = mockCalendar();
    events.get.mockRejectedValueOnce(providerError(404))
      .mockResolvedValueOnce({ data: { ...event, conferenceData: ready, attendees: details.attendees } })
      .mockResolvedValueOnce({ data: { ...event, extendedProperties: {}, conferenceData: ready } });
    events.insert.mockRejectedValueOnce(providerError(409));
    await expect(service.createMeetConsultation(eventId, details)).resolves.toMatchObject({ meetingUrl });
    await expect(service.cancelConsultation(eventId)).rejects.toThrow("conflicting event");
    expect(events.delete).not.toHaveBeenCalled();
  });

  it("updates the same event, retains existing RSVP status, and sends cancellation updates", async () => {
    const { events, service, event } = mockCalendar();
    events.get.mockResolvedValue({ data: { ...event, conferenceData: ready, etag: "known", attendees: [
      { email: details.attendees[0].email, responseStatus: "accepted" }, details.attendees[1],
    ] } });
    await service.updateConsultation(eventId, {
      ...details, attendees: [details.attendees[0], { email: "dean@example.test" }],
      scheduledEnd: "2034-01-01T03:00:00.000Z",
    }, meetingUrl);
    expect(events.patch).toHaveBeenCalledWith(expect.objectContaining({
      eventId, sendUpdates: "all",
      requestBody: expect.objectContaining({
        attendees: [{ email: "adviser@example.test", responseStatus: "accepted" }, { email: "dean@example.test" }],
        end: { dateTime: "2034-01-01T03:00:00.000Z", timeZone: "Asia/Manila" },
      }),
    }), expect.objectContaining({ headers: { "If-Match": "known" } }));
    expect(events.insert).not.toHaveBeenCalled();
    await service.cancelConsultation(eventId);
    expect(events.delete).toHaveBeenCalledWith({ calendarId: "primary", eventId, sendUpdates: "all" }, expect.anything());
  });

  it("blocks invitation updates when the organizer changed the saved Meet room", async () => {
    const { events, service, event } = mockCalendar();
    events.get.mockResolvedValue({ data: { ...event, hangoutLink: "https://meet.google.com/uvw-xyza-bcd" } });
    await expect(service.updateConsultation(eventId, details, meetingUrl)).rejects.toThrow("no longer matches Advisio");
    expect(events.patch).not.toHaveBeenCalled();
  });

  it("restores private event visibility and prevents forwarding invites on retry", async () => {
    const { events, service, event } = mockCalendar();
    events.get.mockResolvedValue({ data: {
      ...event, conferenceData: ready, attendees: details.attendees, visibility: "public", guestsCanInviteOthers: true,
    } });
    await service.updateConsultation(eventId, details, meetingUrl);
    expect(events.patch).toHaveBeenCalledWith(expect.objectContaining({
      requestBody: expect.objectContaining({ visibility: "private", guestsCanInviteOthers: false }),
    }), expect.anything());
  });

  it("reports missing or forbidden organizer configuration without exposing provider diagnostics", async () => {
    await expect(new GoogleCalendarService(null).createMeetConsultation(eventId, details)).rejects.toThrow("not configured");
    const { events, service } = mockCalendar();
    events.get.mockRejectedValue(providerError(403));
    const error = await service.createMeetConsultation(eventId, details).catch((value) => value);
    expect(error.message).toMatch("denied access");
    expect(JSON.stringify(error)).not.toContain("secret data");
  });

  it("only accepts existing Meet room URLs, excluding the former shared room and /new", () => {
    expect(googleMeetUrl(`${meetingUrl}?authuser=0`)).toBe(meetingUrl);
    for (const unsafe of ["javascript:alert(1)", "https://meet.google.com/new", "https://meet.google.com/psf-shyj-wxf",
      "https://meet.google.com@other.test/abc-defg-hij", "https://meet.google.com.evil.test/abc-defg-hij",
      "https://user@meet.google.com/abc-defg-hij"]) {
      expect(googleMeetUrl(unsafe)).toBeNull();
    }
  });
});
