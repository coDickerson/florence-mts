export interface OfficeChannel {
  send(msg: { householdId: string; providerId: string; draftId: string; body: string; now: Date }): Promise<void>;
}
