export function ConsultationMeetAccess({ coHostName }: { coHostName?: string | null }) {
  return <span className="mt-1 block text-xs">
    {coHostName
      ? `Meet co-host: ${coHostName}. Join with your invited Google account. Guest requests are approved inside Meet.`
      : "Join with your invited Google account. Guest admission is managed by the original Meet organizer."}
  </span>;
}
