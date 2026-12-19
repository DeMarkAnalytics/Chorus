export type CredentialActorType = "user" | "agent";
export interface CredentialActor { actorType: CredentialActorType; actorUuid: string }

// Kept apart from credential.service so actor-deleting services need not load the provider registry.
// Run inside the transaction that deletes the actor, so no ciphertext is orphaned.
export async function deleteActorCredentials(
  tx: { designCredential: { deleteMany(args: { where: { companyUuid: string; actorType: string; actorUuid: string } }): unknown } },
  companyUuid: string,
  actor: CredentialActor,
) {
  await tx.designCredential.deleteMany({ where: { companyUuid, ...actor } });
}
