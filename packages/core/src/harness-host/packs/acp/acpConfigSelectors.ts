import type * as acp from '@agentclientprotocol/sdk';

export function findSelectOption(
  options: readonly acp.SessionConfigOption[],
  predicate: (option: acp.SessionConfigOption) => boolean,
): Extract<acp.SessionConfigOption, { type: 'select' }> | undefined {
  return options.find(
    (o): o is Extract<acp.SessionConfigOption, { type: 'select' }> => o.type === 'select' && predicate(o),
  );
}

export function selectChoices(
  option: Extract<acp.SessionConfigOption, { type: 'select' }>,
): acp.SessionConfigSelectOption[] {
  return option.options.flatMap((entry) => ('options' in entry ? entry.options : [entry]));
}
