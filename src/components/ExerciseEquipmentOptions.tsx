import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { colors, spacing, fontSize, fontWeight, borderRadius, layout } from '../theme';
import { EQUIPMENT_OPTIONS, type EquipmentType } from '../utils/exerciseEquipment';

interface Props {
  value: EquipmentType;
  onChange: (value: EquipmentType) => void;
  disabled?: boolean;
}

export default function ExerciseEquipmentOptions({ value, onChange, disabled = false }: Props) {
  return (
    <View style={styles.options} accessibilityRole="radiogroup">
      {EQUIPMENT_OPTIONS.map(option => {
        const selected = value === option.value;
        return (
          <TouchableOpacity
            key={option.value}
            testID={`equipment-${option.value}`}
            style={[styles.option, selected && styles.selected, disabled && styles.disabled]}
            onPress={() => onChange(option.value)}
            disabled={disabled}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ selected, disabled }}
          >
            <Ionicons name={option.icon} size={16} color={selected ? colors.background : colors.textSecondary} />
            <Text style={[styles.label, selected && styles.selectedLabel]}>{option.label}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  option: { minHeight: layout.touchMin, flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingHorizontal: spacing.md, borderWidth: 1, borderColor: colors.border, borderRadius: borderRadius.md, backgroundColor: colors.surface },
  selected: { backgroundColor: colors.primary, borderColor: colors.primary },
  disabled: { opacity: 0.7 },
  label: { color: colors.text, fontSize: fontSize.sm, fontWeight: fontWeight.medium },
  selectedLabel: { color: colors.background },
});
