import type * as React from "react";
import { Checkbox, CollapsibleSection, NumberField, Stack } from "signalk-nearlcrews-ui";
import { GLOBAL_RESEND_HELP } from "../../config/enums.js";
import { MAX_RESEND_SECONDS } from "../../constants.js";

interface Props {
	canboatV4: boolean;
	onEncoder: (value: boolean) => void;
	dryRun: boolean;
	onDryRun: (value: boolean) => void;
	value: number;
	onChange: (next: number) => void;
}

/**
 * Global settings as a compact collapsible section: the resend interval is set
 * once and rarely revisited, so it should not occupy a permanent card ahead
 * of the conversion catalog. The header summary keeps the effective interval
 * visible while the editor is collapsed.
 */
export default function GlobalSettings({
	value,
	onChange,
	dryRun,
	onDryRun,
	canboatV4,
	onEncoder,
}: Props): React.ReactElement {
	return (
		<CollapsibleSection
			title="Global settings"
			summary={dryRun ? "Dry run" : value === 0 ? "Global resend off" : `Resend every ${value} s`}
			summaryPlacement="header"
			summaryVisibility="always"
		>
			<Stack gap={3}>
				<Checkbox
					label="Dry run. Preview PGNs in Status without sending them"
					checked={dryRun}
					onChange={(e) => onDryRun(e.currentTarget.checked)}
				/>
				<Checkbox
					label="Experimental SI encoding for canboatjs 4 only. Leave off on Signal K 2.38.2 and earlier"
					checked={canboatV4}
					onChange={(e) => onEncoder(e.currentTarget.checked)}
				/>
				<NumberField
					label="Global resend interval"
					unit="seconds"
					description={GLOBAL_RESEND_HELP}
					layout="inline"
					value={value}
					onValueChange={onChange}
					min={0}
					max={MAX_RESEND_SECONDS}
					integer
					fallback={0}
				/>
			</Stack>
		</CollapsibleSection>
	);
}
