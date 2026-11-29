type DisplayStage = {entityType:string;key:string;label:string;sortOrder:number;variant?:string|null;icon?:string|null;uploadPermissionLevel?:string|null;tracksOfferExpiry?:boolean;requiresValidUntil?:boolean};
/** Own application/document keys are resolved by the server. This projection
 * carries no transition rights or sender/template configuration. */
export function projectStudentApplicationStages(stages:DisplayStage[], ownKeys:readonly string[]) {
  const owned=new Set(ownKeys);
  return stages.filter(stage=>stage.entityType==='application'&&owned.has(stage.key))
    .map(stage=>({entityType:'application',key:stage.key,label:stage.label,sortOrder:stage.sortOrder,
      variant:stage.variant,icon:stage.icon,uploadPermissionLevel:stage.uploadPermissionLevel,
      tracksOfferExpiry:stage.tracksOfferExpiry,requiresValidUntil:stage.requiresValidUntil}));
}
