import { useScreenStyles, type ScreenColors } from './drive/screenTheme';
import { Modal, View, Text, TouchableOpacity, StyleSheet, ScrollView } from 'react-native';

interface HelpItem { q: string; a: string; }

interface Props {
  visible: boolean;
  onClose: () => void;
  title: string;
  items: HelpItem[];
}

export default function HelpModal({ visible, onClose, title, items }: Props) {
  const { styles } = useScreenStyles(makeStyles);
  return (
    <Modal visible={visible} transparent animationType="slide">
      <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={onClose}>
        <TouchableOpacity activeOpacity={1} style={styles.sheet}>
          <View style={styles.handle} />
          <Text style={styles.title}>{title}</Text>
          <ScrollView showsVerticalScrollIndicator={false}>
            {items.map((item, i) => (
              <View key={i} style={styles.item}>
                <Text style={styles.q}>{item.q}</Text>
                <Text style={styles.a}>{item.a}</Text>
              </View>
            ))}
          </ScrollView>
          <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
            <Text style={styles.closeBtnText}>閉じる</Text>
          </TouchableOpacity>
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
  );
}

const makeStyles = (colors: ScreenColors) => StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.panel, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, maxHeight: '80%' },
  handle: { width: 40, height: 4, backgroundColor: colors.edge, borderRadius: 2, alignSelf: 'center', marginBottom: 16 },
  title: { fontSize: 17, fontWeight: '700', color: colors.fg, marginBottom: 16 },
  item: { marginBottom: 16, paddingBottom: 16, borderBottomWidth: 1, borderBottomColor: colors.edge },
  q: { fontSize: 14, fontWeight: '600', color: colors.accent, marginBottom: 4 },
  a: { fontSize: 13, color: colors.sub, lineHeight: 20 },
  closeBtn: { backgroundColor: colors.field, borderRadius: 10, padding: 14, alignItems: 'center', marginTop: 8 },
  closeBtnText: { color: colors.fg, fontWeight: '600', fontSize: 15 },
});
