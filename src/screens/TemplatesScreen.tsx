import React, { useState, useCallback, useRef } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, Alert, StyleSheet,
  Modal, TextInput, KeyboardAvoidingView, ActivityIndicator, RefreshControl, Pressable,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Sentry from '@sentry/react-native';
import { Swipeable } from 'react-native-gesture-handler';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { TemplatesStackParamList } from '../navigation/TabNavigator';
import { colors, spacing, fontSize, fontWeight, borderRadius, layout, modalStyles } from '../theme';
import { getAllTemplates, createTemplate, deleteTemplate, getTemplateExerciseCountsBatch } from '../services/database';
import { deleteTemplateFromSupabase, fireAndForgetSync } from '../services/sync';
import { formatDate } from '../utils/format';
import type { Template } from '../types/database';

interface TemplateWithCount extends Template {
  exerciseCount: number;
}

type Nav = NativeStackNavigationProp<TemplatesStackParamList, 'TemplatesList'>;

export default function TemplatesScreen() {
  const navigation = useNavigation<Nav>();
  const [templates, setTemplates] = useState<TemplateWithCount[]>([]);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newTemplateName, setNewTemplateName] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [creating, setCreating] = useState(false);
  const listRequest = useRef(0);
  const createInFlight = useRef(false);

  const loadTemplates = useCallback(async (refresh = false) => {
    const request = ++listRequest.current;
    setRefreshing(refresh);
    setLoadError(false);
    try {
      const rows = await getAllTemplates();
      const counts = await getTemplateExerciseCountsBatch(rows.map(template => template.id));
      if (request === listRequest.current) {
        setTemplates(rows.map(template => ({ ...template, exerciseCount: counts.get(template.id) ?? 0 })));
      }
    } catch (error) {
      Sentry.captureException(error);
      if (request === listRequest.current) setLoadError(true);
    } finally {
      if (request === listRequest.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useFocusEffect(useCallback(() => {
    void loadTemplates();
    return () => { listRequest.current += 1; };
  }, [loadTemplates]));

  const createAndOpenTemplate = async (name: string) => {
    if (createInFlight.current) return;
    createInFlight.current = true;
    setCreating(true);
    try {
      const template = await createTemplate(name);
      fireAndForgetSync();
      setShowCreateModal(false);
      navigation.navigate('TemplateDetail', { templateId: template.id, templateName: template.name });
    } catch (error) {
      Sentry.captureException(error);
      Alert.alert('Error', 'Couldn’t create routine. Please try again.');
    } finally {
      createInFlight.current = false;
      setCreating(false);
    }
  };

  const handleCreate = () => {
    setNewTemplateName('');
    setShowCreateModal(true);
  };

  const handleCreateConfirm = () => {
    const name = newTemplateName.trim();
    if (!name) return;
    void createAndOpenTemplate(name);
  };

  const handleLongPress = useCallback((template: Template) => {
    Alert.alert('Delete routine', `Delete "${template.name}"?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          deleteTemplate(template.id).then(() => {
            void loadTemplates();
            return deleteTemplateFromSupabase(template.id);
          }).catch((error) => {
            Sentry.captureException(error);
            Alert.alert('Error', 'Couldn’t delete routine. Please try again.');
          });
        },
      },
    ]);
  }, [loadTemplates]);

  const renderSwipeActions = useCallback((item: Template) => () => (
    <TouchableOpacity
      style={styles.swipeDeleteAction}
      onPress={() => handleLongPress(item)}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityLabel={`Delete ${item.name}`}
    >
      <Ionicons name="trash-outline" size={22} color={colors.background} />
      <Text style={styles.swipeDeleteText}>Delete</Text>
    </TouchableOpacity>
  ), [handleLongPress]);

  const renderItem = useCallback(({ item }: { item: TemplateWithCount }) => (
    <Swipeable
      renderRightActions={renderSwipeActions(item)}
      overshootRight={false}
    >
      <TouchableOpacity
        style={styles.templateRow}
        onPress={() => navigation.navigate('TemplateDetail', { templateId: item.id, templateName: item.name })}
        onLongPress={() => handleLongPress(item)}
        accessibilityRole="button"
      >
        <View style={styles.templateBody}>
          <Text style={styles.templateTitle}>{item.name}</Text>
          <Text style={styles.templateMeta}>
            {item.exerciseCount} {item.exerciseCount === 1 ? 'exercise' : 'exercises'} · Updated {formatDate(item.updated_at)}
          </Text>
        </View>
        <Text style={styles.editLink}>Edit</Text>
      </TouchableOpacity>
    </Swipeable>
  ), [navigation, handleLongPress, renderSwipeActions]);

  return (
    <View style={styles.container}>
      <FlatList
        data={templates.filter(template => template.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))}
        keyExtractor={(t) => t.id}
        renderItem={renderItem}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => loadTemplates(true)} tintColor={colors.primaryLight} />
        }
        ListHeaderComponent={
          <View style={styles.listHeader}>
            <Text accessibilityRole="header" style={styles.title}>Routines</Text>
            <TouchableOpacity
              style={[styles.newButton, creating && styles.newButtonDisabled]}
              onPress={handleCreate}
              disabled={creating}
              accessibilityRole="button"
              accessibilityState={{ busy: creating, disabled: creating }}
              testID="create-template-fab"
            >
              <Ionicons name="add" size={19} color={colors.background} />
              <Text style={styles.newButtonText}>New routine</Text>
            </TouchableOpacity>
            <View style={styles.searchContainer}>
              <Ionicons name="search-outline" size={18} color={colors.textSecondary} />
              <TextInput
                style={styles.searchInput}
                value={search}
                onChangeText={setSearch}
                placeholder="Search routines"
                placeholderTextColor={colors.textSecondary}
                accessibilityLabel="Search routines"
                testID="template-search"
              />
              {search ? <TouchableOpacity onPress={() => setSearch('')} style={styles.clearSearch} accessibilityLabel="Clear routine search"><Ionicons name="close" size={18} color={colors.textSecondary} /></TouchableOpacity> : null}
            </View>
            {loadError && (
              <View style={styles.statusRow}>
                <Text style={styles.statusText}>
                  {templates.length > 0 ? 'Couldn’t refresh routines.' : 'Couldn’t load routines.'}
                </Text>
                <TouchableOpacity style={styles.retry} accessibilityRole="button" onPress={() => loadTemplates(true)}>
                  <Text style={styles.retryText}>Retry</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        }
        ListEmptyComponent={loading ? (
          <ActivityIndicator style={styles.emptyState} color={colors.primaryLight} accessibilityLabel="Loading routines" />
        ) : !loadError && !refreshing ? (
          <View style={styles.emptyState}>
            <Text style={styles.emptyTitle}>{search ? 'No matching routines' : 'No routines yet'}</Text>
            <Text style={styles.templateMeta}>{search ? 'Try a different name.' : 'Create a routine to set up your exercises, sets, and rest.'}</Text>
          </View>
        ) : null}
      />

      <Modal visible={showCreateModal} transparent animationType="fade" onRequestClose={() => { if (!creating) setShowCreateModal(false); }}>
        <KeyboardAvoidingView behavior="padding" style={modalStyles.overlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => { if (!creating) setShowCreateModal(false); }}
            accessible={false}
            importantForAccessibility="no"
            testID="create-routine-backdrop"
          />
          <View style={modalStyles.card}>
            <Text style={modalStyles.title}>New routine</Text>
            <TextInput
              style={modalStyles.input}
              value={newTemplateName}
              onChangeText={setNewTemplateName}
              placeholder="Routine name"
              placeholderTextColor={colors.textMuted}
              accessibilityLabel="Routine name"
              autoFocus
              onSubmitEditing={handleCreateConfirm}
              testID="template-name-input"
            />
            <View style={modalStyles.actions}>
              <TouchableOpacity style={modalStyles.cancelBtn} onPress={() => setShowCreateModal(false)} disabled={creating}>
                <Text style={modalStyles.cancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[modalStyles.confirmBtn, { backgroundColor: colors.primary, opacity: newTemplateName.trim() && !creating ? 1 : 0.5 }]} onPress={handleCreateConfirm} disabled={!newTemplateName.trim() || creating} testID="template-create-btn">
                <Text style={modalStyles.confirmText}>{creating ? 'Creating…' : 'Create'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  list: {
    flexGrow: 1,
    padding: layout.screenPaddingH,
    paddingBottom: 100,
  },
  listHeader: { gap: spacing.md, paddingBottom: spacing.lg },
  title: { color: colors.text, fontSize: fontSize.title, fontWeight: fontWeight.medium, marginTop: spacing.sm },
  searchContainer: { flexDirection: 'row', alignItems: 'center', minHeight: layout.inputHeight, paddingLeft: spacing.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: borderRadius.md },
  searchInput: { flex: 1, color: colors.text, minHeight: layout.touchMin, marginLeft: spacing.sm, fontSize: fontSize.md },
  clearSearch: { minWidth: layout.touchMin, minHeight: layout.touchMin, alignItems: 'center', justifyContent: 'center' },
  emptyState: {
    marginTop: spacing.lg,
    paddingVertical: spacing.md,
    gap: spacing.sm,
  },
  emptyTitle: {
    color: colors.text,
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
  },
  templateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    minHeight: layout.touchMin,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  templateBody: {
    flex: 1,
    gap: spacing.xs,
  },
  templateTitle: {
    color: colors.text,
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
  },
  editLink: { color: colors.primary, fontSize: fontSize.sm, fontWeight: fontWeight.semibold, minHeight: layout.touchMin, textAlignVertical: 'center' },
  templateMeta: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
    fontVariant: ['tabular-nums'],
  },
  swipeDeleteAction: {
    backgroundColor: colors.error,
    justifyContent: 'center',
    alignItems: 'center',
    width: 80,
    borderRadius: borderRadius.lg,
  },
  swipeDeleteText: {
    color: colors.background,
    fontSize: fontSize.xs,
    fontWeight: fontWeight.semibold,
    marginTop: spacing.xxs,
  },
  newButton: {
    alignSelf: 'stretch',
    flexDirection: 'row',
    gap: spacing.xs,
    minHeight: layout.buttonHeight,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: borderRadius.md,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  newButtonDisabled: { opacity: 0.6 },
  newButtonText: { color: colors.background, fontSize: fontSize.md, fontWeight: fontWeight.semibold },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
    backgroundColor: colors.surfaceLight,
    borderRadius: borderRadius.md,
  },
  statusText: { flex: 1, color: colors.text, fontSize: fontSize.sm },
  retry: { minHeight: layout.touchMin, minWidth: layout.touchMin, paddingHorizontal: spacing.sm, justifyContent: 'center' },
  retryText: { color: colors.primaryLight, fontWeight: fontWeight.semibold, fontSize: fontSize.sm },
});
