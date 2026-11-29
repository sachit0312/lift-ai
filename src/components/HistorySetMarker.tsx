import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { borderRadius, colors, fontSize, fontWeight } from '../theme';
import type { SetTag } from '../types/database';
import { getSetTagLabel, setTypeNames } from '../utils/setTagUtils';

export default function HistorySetMarker({ tag, number }: { tag: SetTag; number: number }) {
  return (
    <Text accessibilityLabel={`${setTypeNames[tag]} set ${number}`} style={[styles.marker, styles[tag]]}>
      {getSetTagLabel(tag) ?? number}
    </Text>
  );
}

const styles = StyleSheet.create({
  marker: { width: 30, textAlign: 'center', paddingVertical: 3, overflow: 'hidden', borderRadius: borderRadius.sm, fontSize: fontSize.sm, fontWeight: fontWeight.bold, fontVariant: ['tabular-nums'] },
  working: { backgroundColor: '#33452E', color: colors.success },
  warmup: { backgroundColor: '#4C4227', color: '#F1D68A' },
  failure: { backgroundColor: '#4C302F', color: colors.error },
  drop: { backgroundColor: '#3E3547', color: '#DBC4E7' },
});
